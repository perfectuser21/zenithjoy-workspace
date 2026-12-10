"""只从已冻结的抖音原生本人主页 XML 读取唯一账号。"""
import re
import sys
import xml.etree.ElementTree as ET

def main():
    root = ET.fromstring(sys.stdin.buffer.read())
    rows = list(root.iter('node'))
    if root.tag != 'hierarchy' or not rows or any(n.get('package') != 'com.ss.android.ugc.aweme' for n in rows):
        return 1
    labels = [n.get(k, '') for n in rows for k in ('text', 'content-desc')]
    if '私信' in labels or not any(v == '编辑主页' or v.startswith('切换账号') for v in labels):
        return 1
    ids = {m[1] for v in labels if (m := re.fullmatch(r'抖音号\s*[:：]\s*([a-zA-Z0-9_.-]+)', v.strip()))}
    if len(ids) != 1:
        return 1
    print('douyin_id=' + ids.pop())
    return 0

if __name__ == '__main__':
    sys.exit(main())
