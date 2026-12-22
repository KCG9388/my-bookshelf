# -*- coding: utf-8 -*-
"""Publish firestore.rules through the Firebase console in the project Edge (hs-site).

The firebase CLI is not logged in on this machine, so rules go out through the
console page that is already signed in in the project browser.

  python -I -X utf8 publish_rules.py inspect      # show editor type + what is live now
  python -I -X utf8 publish_rules.py diff         # compare live rules with the local file
  python -I -X utf8 publish_rules.py publish      # paste the local file, press publish, read back

Run the emulator tests first (see rules.test.mjs). Edge must be running:
  python edge_project.py launch hs-site
"""
import pathlib
import sys
import time

sys.path.insert(0, r"E:\SHITTTT\tools\edge_project")
import edge_project as ep  # noqa: E402

NAME = "hs-site"
URL = "https://console.firebase.google.com/project/my-bookshelf-5bfa2/firestore/databases/-default-/security/rules"
LOCAL = pathlib.Path(__file__).resolve().parents[2] / "firestore.rules"

GET_JS = """() => {
  const cm = document.querySelector('.CodeMirror');
  if (cm && cm.CodeMirror) return {kind: 'cm5', text: cm.CodeMirror.getValue()};
  const v = document.querySelector('.cm-content');
  if (v && v.cmView && v.cmView.view) return {kind: 'cm6', text: v.cmView.view.state.doc.toString()};
  if (window.monaco && monaco.editor.getModels().length)
    return {kind: 'monaco', text: monaco.editor.getModels()[0].getValue()};
  return {kind: 'none', text: ''};
}"""

SET_JS = """(text) => {
  const cm = document.querySelector('.CodeMirror');
  if (cm && cm.CodeMirror) { cm.CodeMirror.setValue(text); return 'cm5'; }
  const v = document.querySelector('.cm-content');
  if (v && v.cmView && v.cmView.view) {
    const view = v.cmView.view;
    view.dispatch({changes: {from: 0, to: view.state.doc.length, insert: text}});
    return 'cm6';
  }
  if (window.monaco && monaco.editor.getModels().length) {
    monaco.editor.getModels()[0].setValue(text); return 'monaco';
  }
  return 'none';
}"""

BUTTONS_JS = """() => [...document.querySelectorAll('button')]
  .filter(b => b.offsetParent !== null)
  .map(b => ({t: (b.innerText || '').trim().slice(0, 30), d: b.disabled}))
  .filter(b => b.t)"""


def norm(s):
    return "\n".join(line.rstrip() for line in s.replace("\r\n", "\n").strip().split("\n"))


def page(ctx):
    pg = next((x for x in ctx.pages if "console.firebase.google.com" in x.url), None) or ctx.new_page()
    if "/security/rules" not in pg.url and "/firestore/rules" not in pg.url:
        pg.goto(URL, wait_until="domcontentloaded")
    for _ in range(40):
        got = pg.evaluate(GET_JS)
        if got["kind"] != "none" and got["text"].strip():
            return pg, got
        time.sleep(1)
    return pg, pg.evaluate(GET_JS)


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "inspect"
    local = LOCAL.read_text(encoding="utf-8")
    with ep.playwright() as p:
        b, ctx = ep.connect(p, NAME)
        pg, got = page(ctx)
        print("url   :", pg.url.split("?")[0])
        print("editor:", got["kind"], "| live chars:", len(got["text"]), "| local chars:", len(local))
        same = norm(got["text"]) == norm(local)
        print("live == local:", same)
        if mode == "inspect":
            print("buttons:", pg.evaluate(BUTTONS_JS))
            print("--- live head ---")
            print(got["text"][:400])
            return 0
        if mode == "diff":
            import difflib
            for line in difflib.unified_diff(norm(got["text"]).split("\n"), norm(local).split("\n"),
                                             "live", "local", lineterm="", n=1):
                print(line)
            return 0
        if mode == "publish":
            if got["kind"] == "none":
                print("找不到編輯器,沒動"); return 2
            if same:
                print("線上已經是這份,不用發布"); return 0
            kind = pg.evaluate(SET_JS, local)
            time.sleep(1.5)
            btn = pg.locator("button:visible", has_text="發布").first
            if btn.count() == 0:
                btn = pg.locator("button:visible", has_text="Publish").first
            if btn.count() == 0 or btn.is_disabled():
                print("發布鈕不存在或不能按;按鈕:", pg.evaluate(BUTTONS_JS)); return 3
            btn.click()
            time.sleep(6)
            pg.reload(wait_until="domcontentloaded")
            pg2, got2 = page(ctx)
            ok = norm(got2["text"]) == norm(local)
            print("set via:", kind, "| read back == local:", ok)
            return 0 if ok else 4
    return 0


if __name__ == "__main__":
    sys.exit(main())
