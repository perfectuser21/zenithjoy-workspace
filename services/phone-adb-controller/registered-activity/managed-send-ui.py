"""只解析宿主取得的原生树，返回动作控件和可独立核验的结论。"""
import importlib.util
import json
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

PKG = "com.ss.android.ugc.aweme"
spec = importlib.util.spec_from_file_location("verified_focus", Path(__file__).resolve().parents[1] / "text-input-focus.py")
focus = importlib.util.module_from_spec(spec)
spec.loader.exec_module(focus)


def need(condition):
    if not condition:
        raise ValueError("unverified_ui")


def one(nodes):
    need(len(nodes) == 1)
    return nodes[0]


def center(node):
    need(node.get("enabled") == "true" and node.get("package") == PKG)
    left, top, right, bottom = focus.bounds_rect(node.get("bounds", ""))
    return {"bounds": node.get("bounds"), "point": [(left + right) // 2, (top + bottom) // 2]}


def inspect(q):
    root = ET.parse(q["current"]).getroot()
    rows = list(root.iter("node"))
    need(root.tag == "hierarchy" and rows and all(n.get("package") == PKG for n in rows))
    mode, target, msg = q["mode"], q["target"], q["message"]
    labels = [n.get(k, "") for n in rows for k in ("text", "content-desc")]
    def labelled(label):
        return one([n for n in rows if label in (n.get("text"), n.get("content-desc"))])
    if mode in ("web", "profile", "identity"):
        web = any(n.get("class") == "android.webkit.WebView" for n in rows)
        need((mode == "web") == web and not any(n.get("resource-id") == PKG + ":id/msg_et" for n in rows))
        pattern = r"抖音号\s+" if web else r"抖音号\s*[:：]\s*"
        ids = [m.group(1).casefold() for s in labels if (m := re.fullmatch(pattern + r"([a-zA-Z0-9_.-]+)", s.strip()))]
        need(ids and set(ids) == {target.casefold()})
        if mode == "identity":
            return {"target_verified": True}
        return center(labelled("打开抖音看更多内容" if web else "更多"))
    if mode == "entry":
        visible_ids = [m[1] for label in labels if (m := re.fullmatch(r"抖音号\s*[:：]\s*([a-zA-Z0-9_.-]+)", label.strip()))]
        need(not any(n.get("class") == "android.webkit.WebView" or n.get("resource-id") == PKG + ":id/msg_et" for n in rows))
        if visible_ids:
            need(set(visible_ids) == {target})
        texts = {"发私信", "私信"}
        button = one([n for n in rows if any(n.get(k, "") in texts for k in ("text", "content-desc"))])
        return {**center(button), "target_verified": bool(visible_ids)}

    baseline = q.get("baseline") or q["current"]
    context, _ = focus.douyin_dm_context(baseline)
    focus.douyin_dm_check(baseline, q["current"])
    field = one([n for n in rows if n.get("resource-id") == context["field_id"]])
    messages = one([n for n in rows if n.get("resource-id") == context["messages"]])
    bubbles = [n for n in messages.iter("node") if msg in (n.get("text"), n.get("content-desc"))]
    field_text = field.get("text", "")
    empty = field_text in ("", field.get("hint"))
    if mode == "focus":
        need(empty and not bubbles)
        return center(field)
    if mode in ("ready", "avatar", "avatar_empty"):
        need((empty if mode == "avatar_empty" else field_text == msg) and not bubbles)
        if mode in ("avatar", "avatar_empty"):
            # 两种已经验过的原生结构中，聊天列表前的唯一可点 FrameLayout 是对方头像。
            container = one([n for n in rows if n.get("resource-id") == context["container"]])
            children = list(container)
            need(messages in children)
            avatar = one([n for n in children[:children.index(messages)]
                          if n.get("class") == "android.widget.FrameLayout" and n.get("clickable") == "true"
                          and n.get("resource-id", "") == "" and n.get("content-desc", "") == ""])
            return center(avatar)
        button = labelled("发送")
        need(button.get("clickable") == "true" and button.get("content-desc") == "发送")
        return center(button)
    need(mode == "after")
    for verdict, terms in (("rate_limited", ("给陌生人发送消息过于频繁", "今日私信次数", "消息已达上限", "发送频繁", "频繁发送")),
                           ("restricted", ("暂无法给对方", "仅互关", "仅和他互关", "对方设置了")),
                           ("unknown", ("发送失败",))):
        if any(term in s for term in terms for s in labels if s != msg):
            return {"status": verdict}
    if any("互相关注" in s and "发送消息" in s for s in labels if s != msg):
        return {"status": "restricted"}
    return {"status": "sent" if empty and len(bubbles) == 1 else "unknown"}


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(json.load(sys.stdin))))
    except (ValueError, OSError, ET.ParseError, KeyError, TypeError):
        sys.exit(2)
