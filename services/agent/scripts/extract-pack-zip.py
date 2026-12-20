"""Windows 候选打包所需的 ZIP 解压，不依赖 Git Bash 附带 unzip。"""
import shutil
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile


def extract(archive, destination, binaries):
    destination.mkdir(parents=True, exist_ok=True)
    root = destination.resolve()
    with ZipFile(archive) as z:
        members = z.infolist()
        if not members:
            raise ValueError('空 ZIP')
        for entry in members:
            name = entry.filename
            if ('\\' in name or ':' in name or name.startswith('/') or
                    '..' in name.split('/') or root not in (root / name).resolve().parents):
                raise ValueError(f'非法 ZIP 路径 {name!r}')
        if not binaries:
            z.extractall(root)
            return

        # 两个程序都完整解压后再更新缓存，避免下载或 CRC 失败留下空 exe。
        with tempfile.TemporaryDirectory(dir=root) as folder:
            for name in binaries:
                member, = [item for item in members if item.filename.endswith('/bin/' + name)]
                if not member.file_size:
                    raise ValueError(f'空文件 {name}')
                with z.open(member) as src, (Path(folder) / name).open('wb') as out:
                    shutil.copyfileobj(src, out)
            for name in binaries:
                (Path(folder) / name).replace(root / name)


if __name__ == '__main__':
    extract(sys.argv[1], Path(sys.argv[2]), sys.argv[3:])
