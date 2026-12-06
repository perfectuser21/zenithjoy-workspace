"""在两次真实树观察中核对同一底栏，再返回唯一控件的中心。"""
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PACKAGE = 'com.ss.android.ugc.aweme'
NAV = ('首页', '消息', '我')


def center(xml, width, height):
    nodes = ET.parse(xml).getroot().iter('node')
    targets = {}
    for node in nodes:
        if node.get('package') != PACKAGE:
            continue
        label = node.get('text') or ''
        if label == '发送' or node.get('content-desc') in ('发送', '发送，按钮') or (
            node.get('focused') == 'true' and node.get('class') == 'android.widget.EditText'
        ):
            raise ValueError('SELF_TAB_EDITING')
        if label not in NAV or node.get('content-desc') != label + '，按钮':
            continue
        bounds = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node.get('bounds', ''))
        if not bounds or label in targets or node.get('enabled') != 'true':
            raise ValueError('SELF_TAB_AMBIGUOUS')
        left, top, right, bottom = map(int, bounds.groups())
        if not (0 <= left < right <= width and height * 0.82 < top < bottom <= height):
            raise ValueError('SELF_TAB_BOUNDS')
        targets[label] = ((left + right) // 2, (top + bottom) // 2)
    if set(targets) != set(NAV):
        raise ValueError('SELF_TAB_MISSING')
    home, inbox, me = map(targets.get, NAV)
    if not (home[0] < width * 0.3 < inbox[0] < me[0] and
            width * 0.8 < me[0] and max(home[1], inbox[1], me[1]) - min(home[1], inbox[1], me[1]) < height * 0.035):
        raise ValueError('SELF_TAB_LAYOUT')
    return me


if __name__ == '__main__':
    before, now = map(Path, sys.argv[1:3])
    width, height = map(int, sys.argv[3:5])
    try:
        expected = center(before, width, height)
        if center(now, width, height) != expected:
            raise ValueError('SELF_TAB_MOVED')
        print(*expected)
    except (ValueError, ET.ParseError, OSError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
