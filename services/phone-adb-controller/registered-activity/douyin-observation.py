"""从受管手机原生 XML 读事实，业务 Agent 不可提供 XML 本文。"""
import json
import re
import sys
import xml.etree.ElementTree as ET

PKG = 'com.ss.android.ugc.aweme'


def require(value):
    if not value:
        raise ValueError('PHONE_OBSERVATION_UNVERIFIED')


def extract(doc):
    raw, kind = doc['xml'], doc['kind']
    require(0 < len(raw) <= 4 * 1024 * 1024 and not re.search(r'<!DOCTYPE|<!ENTITY', raw, re.I))
    root = ET.fromstring(raw)
    nodes = list(root.iter('node'))
    require(root.tag == 'hierarchy' and nodes and all(n.get('package') == PKG for n in nodes))
    if kind == 'field':
        fields = [n for n in nodes if n.get('resource-id') == PKG + ':id/et_search_kw' and
                  n.get('class') == 'android.widget.EditText' and n.get('focused') == 'true'
                  and n.get('enabled') == 'true' and n.get('password') == 'false']
        require(len(fields) == 1)
        return fields[0].get('text', '')
    if kind == 'uid':
        values = [n.get('text')[4:] for n in nodes if n.get('text', '').startswith('抖音号：')]
        require(len(values) == 1 and re.fullmatch(r'[\w.\-]{1,100}', values[0]))
        return values[0]
    if kind == 'contains':
        text = doc['value']
        return any(text == n.get('text') or text == n.get('content-desc') for n in nodes)
    if kind == 'profile_share':
        uid, nick = doc['identity']['uid'], doc['identity']['nickname']
        ids = {n.get('text','')[4:] for n in nodes if n.get('text','').startswith('抖音号：')}
        ids.update(n.get('text','')[5:] for n in nodes if n.get('resource-id') == PKG+':id/xm=' and n.get('text','').startswith('抖音号: '))
        require(ids == {uid} and any(n.get('text') == nick for n in nodes))
        choices = [n for n in nodes if n.get('text') == '分享名片']
        require(len(choices) == 1)
        parents = {child: parent for parent in root.iter() for child in parent}
        while choices[0].get('clickable') != 'true':
            choices = [parents[choices[0]]]
    elif kind == 'non_copy_tap':
        # 从现场页面判断该次点击是否可能替换剪贴板，不生成操作建议。
        x, y = map(int, doc['point'])
        for n in nodes:
            label = (n.get('text','') + ' ' + n.get('content-desc','')).strip()
            b = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]',n.get('bounds',''))
            if b and int(b[1]) <= x < int(b[3]) and int(b[2]) <= y < int(b[4]) and re.search(r'复制|分享链接',label):
                raise ValueError('CLIPBOARD_CHANGED')
        return True
    elif kind == 'comments':
        choices = [n for n in nodes if re.fullmatch(r'评论[^，]*，按钮', n.get('content-desc', ''))]
    elif kind == 'share':
        choices = [n for n in nodes if re.fullmatch(r'分享[^，]*，按钮', n.get('content-desc', ''))]
    elif kind == 'copy':
        require(any(n.get('text') == '分享给' for n in nodes))
        choices = [n for n in nodes if n.get('text') in ('复制链接', '分享链接') or n.get('content-desc') == '复制链接']
    elif kind == 'scratch':
        choices = [n for n in nodes if n.get('text') == '搜索' or n.get('content-desc') in ('搜索', '搜索，按钮') or n.get('resource-id') == PKG + ':id/et_search_kw']
    else:
        raise ValueError('UNKNOWN_OBSERVATION')
    choices = [n for n in choices if n.get('clickable') == n.get('enabled') == 'true']
    x, y = map(int, doc['point'])
    def contains(n):
        b = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', n.get('bounds', ''))
        return b and int(b[1]) <= x < int(b[3]) and int(b[2]) <= y < int(b[4])
    require(len(choices) == 1 and contains(choices[0]))
    return True


if __name__ == '__main__':
    try:
        print(json.dumps(extract(json.load(sys.stdin)), ensure_ascii=False))
    except (ValueError, KeyError, ET.ParseError, TypeError):
        sys.exit(2)
