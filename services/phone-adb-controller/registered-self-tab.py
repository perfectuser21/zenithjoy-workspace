"""核验 Agent 指定的控件边界在两份真实树中都对应安全的本人入口。"""
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PACKAGE = 'com.ss.android.ugc.aweme'
NAV = ('首页', '消息', '我')


def verify_selection(xml, width, height, selection):
    nodes = ET.parse(xml).getroot().iter('node')
    targets = {}
    identity = None
    for node in nodes:
        if node.get('bounds') == selection:
            if identity is not None or node.get('package') != PACKAGE or node.get('text') != '我' or (
                node.get('content-desc') != '我，按钮' or node.get('enabled') != 'true'
            ):
                raise ValueError('SELF_TAB_SELECTION')
            identity = (node.get('class'), node.get('resource-id'))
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
    if identity is None:
        raise ValueError('SELF_TAB_SELECTION')
    return identity


if __name__ == '__main__':
    try:
        if len(sys.argv) != 6:
            raise ValueError('SELF_TAB_SELECTION_REQUIRED')
        before, now = map(Path, sys.argv[1:3])
        width, height = map(int, sys.argv[3:5])
        selection = sys.argv[5]
        rect = re.fullmatch(r'\[(\d{1,5}),(\d{1,5})\]\[(\d{1,5}),(\d{1,5})\]', selection)
        if not rect:
            raise ValueError('SELF_TAB_SELECTION')
        expected = verify_selection(before, width, height, selection)
        if verify_selection(now, width, height, selection) != expected:
            raise ValueError('SELF_TAB_MOVED')
        left, top, right, bottom = map(int, rect.groups())
        print((left + right) // 2, (top + bottom) // 2)
    except (ValueError, ET.ParseError, OSError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(2)
