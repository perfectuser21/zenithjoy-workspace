"""Compare every downloadable Debian binary selected by the two signed APT indexes."""
from email.parser import Parser
from hashlib import sha256
from pathlib import Path
import re
import sys

plan, original, peer, *archive = map(Path, sys.argv[1:])
def archive_records(path):
    packages = {}
    for paragraph in path.read_text().strip().split('\n\n'):
        record = Parser().parsestr(paragraph, headersonly=True)
        if not record.get('Filename'):
            continue
        key = (record['Package'], record['Version'], record['Architecture'])
        digest = record.get('SHA256', '')
        if not all(key) or not re.fullmatch(r'[0-9a-f]{64}', digest):
            raise SystemExit('APT_PACKAGE_HASH_MISSING')
        if key in packages and packages[key] != digest:
            raise SystemExit('APT_PACKAGE_HASH_AMBIGUOUS ' + str(key))
        packages[key] = digest
    return packages

def selected(records, spec):
    name, version = spec.split('=', 1)
    package, _, arch = name.partition(':')
    matches = {key: digest for key, digest in records.items()
               if key[:2] == (package, version) and (not arch or arch == key[2])}
    if not matches:
        raise SystemExit('APT_PACKAGE_HASH_MISSING ' + spec)
    return matches

def file_digest(path):
    digest = sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()

expected, actual = archive_records(original), archive_records(peer)
specs = plan.read_text().splitlines()
verified = {}
for spec in specs:
    matched = selected(expected, spec)
    if matched != selected(actual, spec):
        raise SystemExit('APT_PACKAGE_HASH_MISMATCH ' + spec)
    verified.update(matched)

if archive:
    directory, = archive
    archives = {
        f"{name}_{version.replace(':', '%3a')}_{arch}.deb": digest
        for (name, version, arch), digest in verified.items()
    }
    downloaded = {path.name: path for path in directory.glob('*.deb')}
    if downloaded.keys() != archives.keys():
        raise SystemExit('APT_ARCHIVE_SET_MISMATCH')
    for name, path in downloaded.items():
        if path.is_symlink() or not path.is_file():
            raise SystemExit('APT_ARCHIVE_FILE_INVALID')
        if file_digest(path) != archives[name]:
            raise SystemExit('APT_ARCHIVE_HASH_MISMATCH ' + name)
    print('PREFLIGHT_APT_ARCHIVES verified packages=' + str(len(downloaded)))
else:
    print('PREFLIGHT_APT_PACKAGE_HASHES identical packages=' + str(len(specs)))
