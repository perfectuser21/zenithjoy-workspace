#!/usr/bin/env python3
"""Codex 实际加载清单。文件 CAS 由部署事务持有，绝不覆盖用户技能授权。"""
import importlib.util
import json
import os
import pwd
from pathlib import Path
import re
import subprocess
import sys

spec = importlib.util.spec_from_file_location('phone_transaction', Path(__file__).with_name('deployment-transaction.py'))
tx = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tx)
require = tx.require
spec = importlib.util.spec_from_file_location('phone_installed', Path(__file__).with_name('deployment-installed.py'))
installed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installed)


def names(values):
    require(isinstance(values, list) and len(values) <= 100 and
            all(isinstance(v, str) and re.fullmatch('[A-Za-z0-9_-]{1,80}', v) for v in values) and
            len(set(values)) == len(values), 'invalid authored config names')
    return values


def save(path, record):
    value = {k: v for k, v in record.items() if k != 'sha256'}
    value['sha256'] = tx.digest(tx.canonical(value))
    tx.atomic_bytes(path, tx.canonical(value))
    return value


def read(path):
    value = json.loads(tx.regular(path)[0])
    require(value.get('sha256') == tx.digest(tx.canonical({k: v for k, v in value.items() if k != 'sha256'})), 'config snapshot digest mismatch')
    require(value.get('schema_version') == 2, 'previous deployment authorization frozen')
    for group in ('before', 'after'):
        names(value[group])
    return value


def active_skills(home, load=installed.codex_skills):
    workspace = home / '.local/share/zenithjoy/commander'
    if not workspace.exists() and not workspace.is_symlink():
        return []
    require(workspace.is_dir() and workspace.resolve() == workspace, 'invalid Commander workspace')
    skills = load(home, workspace)
    active = sorted(names([row['name'] for row in skills if row.get('scope') == 'repo']))
    for key in active:
        installed.require_skill(skills, key, 'repo', workspace / '.agents/skills' / key / 'SKILL.md')
    return active


def prepare_config(path, skills, get):
    requested = sorted(names(skills))
    require('workflow-commander' in requested, 'invalid transaction identity')
    if path.exists():
        old = read(path)
        require(old['after'] == requested, 'config transaction identity mismatch')
        return old
    before = sorted(names(get()))
    require(set(before) <= set(requested), 'unexpected skills in workspace')
    return save(path, {'schema_version': 2, 'before': before, 'after': requested})


def verify_config(path, get, direction):
    record = read(path)
    require(sorted(names(get())) == record[direction], 'Codex authorization conflict')
    return record


if __name__ == '__main__':
    try:
        action, transaction = sys.argv[1:3]
        home = Path(pwd.getpwuid(os.getuid()).pw_dir).resolve()
        tx.owned(home, transaction)
        path = tx.transaction_directory(home, transaction) / 'effects.json'
        def current():
            return active_skills(home)
        if action == 'prepare':
            prepare_config(path, json.load(sys.stdin)['skills'], current)
        elif action in ('apply', 'verify-installed'):
            verify_config(path, current, 'after')
        elif action in ('restore', 'verify-restored'):
            verify_config(path, current, 'before')
        else:
            raise ValueError('invalid config operation')
        print(json.dumps({'verified': True, 'operation': action}))
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        print('phone deployment authorization readback failed', file=sys.stderr)
        sys.exit(1)
