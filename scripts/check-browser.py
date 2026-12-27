"""Optional Chromium tests. Always create and own the server, profile and files."""

import argparse
import csv
import hashlib
import json
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path
from runpy import run_path

from playwright.sync_api import expect, sync_playwright

SCENARIOS = ("world", "components", "responsive", "failures", "tabs", "safeguards", "idle", "additions", "channels", "motion")


def connect(proc, port):
    url = f"http://127.0.0.1:{port}"
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + 35
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            raise RuntimeError(f"Server exit {proc.returncode}")
        try:
            with client.open(url + "/healthz", timeout=0.75) as response:
                if response.status == 200 and json.load(response)["ready"]:
                    with client.open(url + "/api/session", timeout=1) as session:
                        assert json.load(session)["data"]["mode"] == "demo"
                    return url
        except OSError:
            time.sleep(0.12)
    raise TimeoutError("Demo server unavailable")


def scenario(name, browser, directory, site):
    cap = directory / name
    cap.mkdir()
    state = cap / "fixture"
    problems = []
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    context = browser.new_context(
        viewport={"width": 1536, "height": 1024},
        locale="zh-CN",
        timezone_id="Asia/Shanghai",
        accept_downloads=True,
    )
    page = context.new_page()
    with (cap / "server.txt").open("w", encoding="utf-8") as logfile:
        proc = subprocess.Popen(
            ["node", "dist/server/index.js", "--demo", "--demo-data", str(state), "--port", str(port)],
            cwd=site,
            stdout=logfile,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            url = connect(proc, port)
            exercise(name, url, page, state, cap, problems)
        except Exception:
            if not page.is_closed():
                page.screenshot(path=cap / "failure.png", animations="disabled")
            raise
        finally:
            try:
                context.close()
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=10)
                (cap / "browser.json").write_text(
                    json.dumps(problems, ensure_ascii=False, indent=2), encoding="utf-8"
                )
    assert not problems, problems


def exercise(name, url, page, state, cap, problems):
    def watch(target):
        target.set_default_timeout(12000)
        target.on(
            "console",
            lambda msg: problems.append([msg.type, msg.text[:240]])
            if msg.type in ("warning", "error")
            else None,
        )
        target.on("pageerror", lambda error: problems.append(["pageerror", str(error)[:240]]))
        target.on(
            "response",
            lambda res: problems.append(["http", res.status, res.url]) if res.status >= 400 else None,
        )

    def shot(filename, full=False):
        page.evaluate("()=>document.fonts.ready")
        page.screenshot(path=cap / (filename + ".png"), full_page=full, animations="disabled")

    def size(w, h):
        page.set_viewport_size({"width": w, "height": h})
        page.evaluate("()=>new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(()=>res())))")

    def body():
        return page.locator("body").inner_text()

    def go(to):
        page.goto(url + "/#/" + to, wait_until="domcontentloaded")
        page.locator("main h1").wait_for()
        page.locator("main .panel, main .hero, main form").first.wait_for()
        page.locator("main .loading").first.wait_for(state="hidden")

    watch(page)
    page.goto(url + "/", wait_until="load")
    page.locator(".hero").wait_for()
    page.evaluate("()=>document.fonts.ready")

    def btn(name):
        return page.get_by_role("button", name=name, exact=True)

    def link(name):
        return page.get_by_role("link", name=name, exact=True)

    def txt(name):
        return page.get_by_text(name, exact=True)

    def disp(el):
        return el.wait_for(state="visible")

    def press(name):
        btn(name).first.click()

    def nav(name):
        if page.locator(".mobile-menu").is_visible():
            press("展开菜单")
        link(name).click()
        expect(page.locator("main h1")).to_have_text(name)
        page.locator("main .loading").first.wait_for(state="hidden")

    def get(path):
        response = page.request.get(url + "/api/" + path)
        assert response.ok, (response.status, path)
        return response.json()["data"]

    def run(name, again="succeeded"):
        with page.expect_response(
            lambda r: r.request.method == "POST" and r.url in [url + "/api/actions", url + "/api/import"]
        ) as r:
            if isinstance(name, str):
                press(name)
            else:
                name.click()
        res = r.value
        assert res.status == 202, (res.status, res.text())
        job = {"id": res.request.headers.get("x-request-id") or res.request.post_data_json["id"]}
        for _ in range(120):
            job = get("jobs/" + job["id"])
            if job["state"] not in ("running", "queued"):
                break
            page.wait_for_timeout(100)
        print("Task", job["label"], job["state"], job["message"][:70], flush=True)
        assert job["state"] == again, job["message"]
        page.wait_for_function('()=>!document.querySelector(".toast .spin")')
        page.wait_for_timeout(220)
        return job

    def savefile(control, filename):
        with page.expect_download() as pending:
            control.click()
        result = pending.value
        assert result.failure() is None, result.failure()
        target = cap / filename
        result.save_as(target)
        return target

    def cancel():
        page.keyboard.press("Escape")
        page.locator("dialog[open]").first.wait_for(state="hidden")

    def see(text):
        expect(page.locator("body")).to_contain_text(text)

    def close():
        page.locator("dialog[open] header .icon-button").click()
        page.locator("dialog[open]").first.wait_for(state="hidden")

    def trend():
        plot = page.locator(".plot")
        disp(plot.locator("svg"))
        box = plot.bounding_box()
        page.mouse.move(box["x"] + box["width"] * 0.66, box["y"] + box["height"] * 0.42)
        disp(plot.locator(".tooltip"))
        assert "UPS" in plot.locator(".tooltip").inner_text()

    if name == "world":
        trend()
        shot("overview-hover")
        page.keyboard.press("Tab")
        page.locator(".plot").focus()
        page.keyboard.press("ArrowLeft")
        disp(page.locator(".tooltip"))
        for span in ["6h", "24h", "7d", "1h"]:
            with page.expect_response(lambda r: r.url == url + "/api/series?span=" + span) as response:
                page.get_by_label("趋势时间范围").select_option(span)
            assert response.value.ok
        press("告警通知")
        see("当前没有需要处理的告警")
        cancel()
        press("刷新状态")
        expect(btn("刷新状态")).to_be_enabled()
        press("停止")
        see("断开 3 名玩家")
        press("取消")
        assert len(get("activity")["jobs"]) == 1
        run("保存游戏")
        run("立即备份")
        nav("存档")
        expect(page.locator("tbody tr")).to_have_count(2)
        page.get_by_placeholder("搜索存档名称").fill("不存在的备份")
        see("没有匹配的记录")
        page.get_by_placeholder("搜索存档名称").fill("")
        page.get_by_label("备份类型").select_option("manual")
        expect(page.locator("tbody tr")).to_have_count(1)
        press("备份详情与恢复")
        expect(page.locator(".file-member")).to_have_count(3)
        shot("detail")
        run("重新校验")
        source = savefile(link("下载备份 _lastexit_").first, "archive.zip")
        with zipfile.ZipFile(source) as z:
            names = z.namelist()
            assert sorted(names) == [
                "_lastexit_.dsv",
                "_lastexit_.moddsv",
                "_lastexit_.server",
                "manifest.json",
            ], names
            assert z.testzip() is None
            captured = {n: z.read(n) for n in names if n != "manifest.json"}
            for ent in json.loads(z.read("manifest.json"))["members"]:
                val = captured[ent["fileName"]]
                assert ent["bytes"] == len(val) and ent["sha256"] == hashlib.sha256(val).hexdigest()
        press("上传备份")
        page.locator("dialog[open] input[type=file]").set_input_files(source)
        run("上传并校验")
        expect(page.locator("tbody tr")).to_have_count(3)
        assert "上传导入" in page.locator("tbody tr").first.inner_text()
        shot("saves")
        press("备份详情与恢复")
        press("恢复备份")
        see("恢复会替换当前存档整组文件。")
        shot("restore-prompt")
        cancel()
        assert len(get("storage")["backups"]) == 3
        nav("玩家")
        page.get_by_placeholder("搜索玩家或星球").fill("Nova")
        expect(page.locator("tbody tr")).to_have_count(1)
        press("断开连接")
        see("本次连接")
        run("确认执行")
        assert get("overview")["host"]["playerCount"] == 2
        press("进出记录")
        see("Nova")
        nav("存档")
        press("备份详情与恢复")
        press("恢复备份")
        see("断开 2 名玩家")
        job = run("确认恢复")
        assert len(get("storage")["backups"]) >= 4
        assert get("overview")["host"]["state"] == "running"
        for k, val in captured.items():
            assert (state / "world" / k).read_bytes() == val, k
        press("游戏存档")
        see("_lastexit_.moddsv")
        nav("总览")
        press("重启")
        run("确认重启")
        press("停止")
        run("确认停止")
        see("已停止")
        shot("stopped")
        page.reload()
        disp(btn("启动服务器"))
        run("启动服务器")
        see("运行中")
        press("查看全部")
        see("任务历史")
        page.get_by_placeholder("搜索操作、结果或任务编号").fill(job["id"])
        expect(page.locator("tbody tr")).to_have_count(1)
        press("查看恢复备份详情")
        see("SHA-256")
        shot("steps")
        close()
        nav("服务器")
        press("网络")
        disp(page.locator(".plot"))
        press("游戏日志")
        press("暂停刷新")
        disp(btn("继续刷新"))
        page.get_by_placeholder("搜索日志内容").fill("已")
        page.get_by_label("日志等级").select_option("info")
        shot("logs")
        press("继续刷新")
        print("PASSED core browser flow")

    elif name == "components":
        size(1280, 860)
        nav("客户端")
        press("预览邀请说明")
        see("示例地址")
        cancel()
        before = get("activity")["jobs"]
        see("已同步")
        disp(link("下载").first)
        target = savefile(link("下载").first, "profile.r2z")
        with zipfile.ZipFile(target) as z:
            assert z.namelist() == ["export.r2x"]
            profile = json.loads(z.read("export.r2x"))
            assert len(profile["mods"]) == 10
            assert all(m["enabled"] for m in profile["mods"])
            assert "ServerPassword" not in str(profile)
        assert hashlib.sha256(target.read_bytes()).hexdigest() == get("addons")["profile"]["sha256"]
        assert get("activity")["jobs"] == before
        txt("查看并核对 SHA-256").first.click()
        page.get_by_label("选择本机下载包").set_input_files(target)
        see("文件与面板上的下载包一致")
        shot("client-package")
        press("版本清单")
        see("0.9.27")
        press("连接排查")
        page.locator(".faq summary").first.click()
        see("BepInEx 和 Nebula")
        nav("模组")
        page.get_by_placeholder("搜索已安装的模组").fill("BulletTime")
        expect(page.locator("tbody tr")).to_have_count(1)
        press("BulletTime")
        run("锁定版本")
        press("BulletTime")
        run("解锁版本")
        page.get_by_placeholder("搜索已安装的模组").fill("DeliverySlotsTweaks")
        press("DeliverySlotsTweaks")
        press("停用")
        see("将断开")
        run("确认执行")
        see("已停用")
        nav("客户端")
        see("9 个模组")
        reduced = savefile(link("下载").first, "reduced.r2z")
        with zipfile.ZipFile(reduced) as z:
            mods = json.loads(z.read("export.r2x"))["mods"]
            assert len(mods) == 9 and not any("DeliverySlotsTweaks" in m["name"] for m in mods)
        assert hashlib.sha256(reduced.read_bytes()).hexdigest() == get("addons")["profile"]["sha256"]
        nav("模组")
        page.get_by_placeholder("搜索已安装的模组").fill("DeliverySlotsTweaks")
        press("DeliverySlotsTweaks")
        press("启用")
        run("确认执行")
        see("已启用")
        nav("客户端")
        see("10 个模组")
        restored = savefile(link("下载").first, "restored.r2z")
        assert restored.read_bytes() == target.read_bytes()
        nav("模组")
        press("配置文件")
        press("nebula.cfg")
        see("已隐藏")
        assert "ServerPassword" not in body() and "RemoteAccessPassword" not in body()
        page.get_by_label("MaxMessages").fill("120")
        shot("mod-config")
        press("应用更改 (1)")
        run("确认执行")
        press("nebula.cfg")
        expect(page.get_by_label("MaxMessages")).to_have_value("120")
        cancel()
        press("变更记录")
        press("回退")
        run("确认执行")
        press("配置文件")
        press("nebula.cfg")
        expect(page.get_by_label("MaxMessages")).to_have_value("80")
        close()
        press("发现模组")
        see("Demo-OrbitNotes")
        txt("如何将新模组加入本地仓库？").click()
        see("node dist/server/addons/stage.js --help")
        txt("如何将新模组加入本地仓库？").click()
        page.locator(".offers summary").first.click()
        see("复制包名、版本和依赖")
        shot("package-review")
        press("安装")
        run("确认执行")
        press("已安装")
        page.get_by_placeholder("搜索已安装的模组").fill("OrbitNotes")
        press("OrbitNotes")
        press("移除")
        run("确认执行")
        see("没有匹配的模组")
        nav("版本")
        run("检查更新")
        see("240002")
        run("锁定当前构建")
        expect(btn("安装构建 240002")).to_be_disabled()
        run("解除锁定")
        press("安装构建 240002")
        shot("version-confirm")
        run("确认执行")
        assert get("steam")["installed"] == "240002"
        press("更新记录")
        shot("version-history")
        press("回退版本")
        run("确认执行")
        assert get("steam")["installed"] == "240001"
        nav("设置")
        page.get_by_label("服务器名称").fill("逐光二号")
        page.locator(".preferences input[type=number]").first.fill("2")
        expect(btn("预览更改")).to_be_disabled()
        page.locator(".preferences input[type=number]").first.fill("15")
        page.get_by_role("switch").check()
        press("预览更改")
        see("逐光二号")
        shot("settings-preview")
        run("保存设置")
        assert get("overview")["settings"]["value"]["name"] == "逐光二号"
        press("设置历史")
        shot("settings-history")
        press("恢复")
        run("确认执行")
        nav("总览")
        see("逐光")
        assert get("overview")["settings"]["value"]["name"] == "逐光"
        press("管理员菜单")
        press("退出登录")
        disp(btn("进入演示环境"))
        page.reload()
        disp(btn("进入演示环境"))
        shot("signin")
        press("进入演示环境")
        see("运行中")
        print("PASSED package/version/settings browser flow")

    elif name == "responsive":

        def checkfit(route):
            problem = page.evaluate("""() => {
                const view = document.documentElement.clientWidth
                const out = [...document.querySelectorAll('main button,main a,main select,main input,main .panel,dialog[open] button, dialog[open] input, dialog[open] select')].filter(el=>{
                    const b=el.getBoundingClientRect()
                    return b.width>0&&(b.x< -1||b.right>view+1|| (el.matches('button,a')&&(el.scrollWidth>el.clientWidth+4)))
                }).map(el=>[el.tagName,el.className,el.textContent.slice(0,30),el.scrollWidth,el.clientWidth])
                return {view,doc:document.documentElement.scrollWidth,out}
            }""")
            if problem["view"] != problem["doc"] or problem["out"]:
                overflow.append([route, problem])
            if route == "overview":
                assert page.evaluate("""()=>{const c=document.querySelector('.hero').getBoundingClientRect()
                  return [...document.querySelectorAll('.hero .identity h2,.hero .presence,.hero .address,.hero .controls')].every(el=>{
                    const a=el.getBoundingClientRect()
                    return a.top>=c.top&&a.bottom<=c.bottom&&a.left>=c.left&&a.right<=c.right+1
                  })}"""), ("hero boundary", w, h)

        overflow = []
        size(390, 844)
        press("展开菜单")
        disp(page.get_by_role("dialog", name="导航菜单"))
        shot("menu")
        press("收起菜单")
        for action in ("保存游戏", "立即备份", "重启", "停止"):
            expect(btn(action).locator("span")).to_be_visible()
        nav("模组")
        press("BulletTime")
        see("正在使用此模组")
        expect(btn("停用")).to_be_disabled()
        expect(btn("移除")).to_be_disabled()
        shot("dependencies")
        checkfit("dependencies")
        cancel()
        nav("存档")
        press("备份详情与恢复")
        checkfit("backup details")
        shot("mobile-backup-details")
        press("恢复备份")
        see("断开 3 名玩家")
        shot("mobile-restore")
        cancel()
        nav("设置")
        page.get_by_label("服务器名称").fill("测试超长的服务器名无论显示宽度如何都可以准确查看关键信息不丢失")
        page.get_by_label("游戏连接地址").fill(
            "an-example-long-game-address-012345678901234567890123456789.domain.example.com:12345"
        )
        press("预览更改")
        checkfit("settings preview")
        shot("long-settings")
        run("保存设置")
        nav("总览")
        see("测试超长")
        shot("long-mobile")
        for route in [
            "overview",
            "players",
            "saves",
            "versions",
            "mods",
            "clients",
            "server",
            "settings",
            "activity",
        ]:
            go(route)
            for w, h in [
                (1440, 960),
                (1280, 720),
                (1024, 768),
                (900, 640),
                (768, 1024),
                (746, 900),
                (620, 780),
                (430, 932),
                (390, 844),
                (360, 740),
                (320, 640),
            ]:
                size(w, h)
                checkfit(route)
                if w == 390:
                    shot(route + "-390", True)
                if route == "overview" and w in [1440, 768, 320]:
                    shot(route + "-" + str(w))
        nav("设置")
        press("设置历史")
        press("恢复")
        run("确认执行")
        nav("总览")
        press("立即备份")
        see("备份存档完成")
        nav("存档")
        expect(page.locator("tbody tr")).to_have_count(2)
        press("备份详情与恢复")
        press("恢复备份")
        run("确认恢复")
        nav("玩家")
        see("在线玩家 · 2")
        nav("服务器")
        press("游戏日志")
        checkfit("logs")
        shot("logs-mobile", True)
        nav("总览")
        size(390, 844)
        trend()
        shot("mobile-chart")
        print("overflow", json.dumps(overflow, ensure_ascii=False)[:1200])
        (cap / "overflow.json").write_text(
            json.dumps(overflow, ensure_ascii=False, indent=2), encoding="utf8"
        )
        assert not overflow, overflow
        print("PASSED mobile browser actions")

    elif name == "failures":
        nav("服务器")
        press("性能记录")
        see("时段采样覆盖率")
        for span in ["6h", "24h", "7d", "1h"]:
            with page.expect_response(lambda r: r.url == url + "/api/performance?span=" + span) as response:
                page.get_by_label("统计时段").select_option(span)
            assert response.value.ok
            disp(link("导出 CSV"))
            href = link("导出 CSV").get_attribute("href")
            assert "span=" + span in href
        press("重新统计")
        expect(btn("重新统计")).to_be_enabled()
        target = savefile(link("导出 CSV"), "telemetry.csv")
        with target.open("r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))
        active = [
            r
            for r in rows
            if r["state"] == "running"
            and r["player_count"] != ""
            and int(r["player_count"]) > 0
            and r["ups"] != ""
        ]
        passed = [r for r in active if float(r["ups"]) >= 60]
        assert 114 < len(rows) <= 240 and all(r["source"] == "demo" for r in rows)
        assert len({r["time_utc"] for r in rows}) == len(rows)
        expect(page.locator(".readouts div").first).to_contain_text(f"{len(passed)} / {len(active)}")
        print("CSV verified", len(rows), len(passed), len(active))
        txt("如何读这份统计").click()
        for w, h in [(1536, 1024), (1024, 768), (768, 1024), (390, 844), (320, 640)]:
            size(w, h)
            shot("performance-" + str(w), True)
            assert page.evaluate("document.body.scrollWidth<=document.documentElement.clientWidth")
        size(1366, 768)
        nav("存档")
        bad = cap / "incomplete.zip"
        with zipfile.ZipFile(bad, "w") as z:
            z.writestr("incomplete.dsv", b"demo")
        press("上传备份")
        page.locator("dialog[open] input[type=file]").set_input_files(bad)
        failed = run("上传并校验", "failed")
        shot("import-error")
        assert len(get("storage")["backups"]) == 1
        assert get("overview")["host"]["playerCount"] == 3
        nav("活动记录")
        page.get_by_label("任务状态").select_option("failed")
        expect(page.locator("tbody tr")).to_have_count(1)
        press("查看导入备份详情")
        see(failed["message"])
        shot("error-detail")
        close()
        nav("服务器")
        press("游戏日志")
        log = savefile(link("下载近期日志"), "logs.txt").read_text(encoding="utf-8-sig")
        assert "示例" in log or "隔离演示" in log
        assert "Password" not in log and ":\\" not in log
        print("PASSED export and failure flow", problems)
        assert not problems, problems

    elif name == "tabs":
        other = page.context.new_page()
        watch(other)
        other.goto(url + "/#/saves", wait_until="load")
        expect(other.locator("tbody tr")).to_have_count(1)
        before = get("overview")["lastCompletedId"]
        job = run("立即备份")
        expect(other.locator("tbody tr")).to_have_count(2)
        assert get("overview")["lastCompletedId"] == job["id"] != before
        other.get_by_role("link", name="总览", exact=True).click()
        other.get_by_role("button", name="停止", exact=True).click()
        expect(other.locator("dialog[open]")).to_contain_text("断开 3 名玩家")
        previous = get("overview")["host"]
        press("重启")
        run("确认重启")
        expect(page.locator(".hero")).to_contain_text("运行中")
        assert get("overview")["host"]["playerCount"] == 2
        expect(other.locator("dialog[open]")).to_contain_text("断开 3 名玩家")
        page, other = other, page
        expect(page.locator("dialog[open]")).to_contain_text("请取消后重新确认")
        expect(btn("确认停止")).to_be_disabled()
        shot("cancel-stale-stop")
        press("取消")
        # A second tab can still submit an old confirmation directly. It must fail on the server too.
        blocked_id = str(uuid.uuid4())
        res = page.request.post(
            url + "/api/actions",
            headers={"Origin": url, "x-dyson": "console", "x-csrf": get("session")["csrf"]},
            data={
                "id": blocked_id,
                "action": {"type": "stop"},
                "confirmed": True,
                "expected": {
                    "state": previous["state"],
                    "pid": previous["pid"],
                    "playerCount": previous["playerCount"],
                    "connections": [p["id"] for p in previous["players"]],
                },
            },
        )
        assert res.status == 202, res.status
        for _ in range(120):
            blocked = get("jobs/" + blocked_id)
            if blocked["state"] not in ("running", "queued"):
                break
            page.wait_for_timeout(100)
        assert blocked["state"] == "failed"
        assert "玩家" in blocked["message"] or "进程" in blocked["message"]
        assert get("overview")["host"]["state"] == "running"
        assert get("overview")["recovery"]["wanted"]
        nav("活动记录")
        press("查看停止服务器详情")
        see(blocked["message"])
        shot("failure-details")
        close()
        other.close()
        print("PASSED cross-tab synchronization and frozen confirmation", flush=True)

    elif name == "safeguards":
        expect(page.locator(".save-times time")).to_have_count(3)
        for metric, label in [
            ("cpu", "CPU"),
            ("network", "接收"),
            ("players", "在线玩家"),
            ("memory", "内存"),
            ("speed", "UPS"),
        ]:
            page.get_by_label("趋势指标").select_option(metric)
            expect(page.locator(".trend .legend")).to_contain_text(label)
            page.locator(".plot").focus()
            page.keyboard.press("End")
            expect(page.locator(".plot .tooltip")).to_contain_text(label)
        page.locator(".save-times").click()
        expect(page.locator("tbody tr")).to_have_count(1)
        # This is a complete two-file archive, but it would lose this world's mod file.
        pair = cap / "two-files.zip"
        with zipfile.ZipFile(pair, "w") as z:
            for member in ("_lastexit_.dsv", "_lastexit_.server"):
                z.write(state / "world" / member, member)
        press("上传备份")
        page.locator("dialog[open] input[type=file]").set_input_files(pair)
        run("上传并校验")
        checks = page.get_by_role("group", name="备份校验状态")
        expect(checks).to_contain_text("已校验 2")
        checks.get_by_role("button", name="待校验 0").click()
        see("没有匹配的记录")
        checks.get_by_role("button", name="已校验 2").click()
        page.get_by_label("备份类型").select_option("imported")
        expect(page.locator("tbody tr")).to_have_count(1)
        assert "上传导入" in btn("备份详情与恢复").get_attribute("aria-description")
        press("备份详情与恢复")
        see("所选备份缺少该文件")
        expect(btn("恢复备份")).to_be_disabled()
        shot("missing-sidecar")
        size(390, 844)
        shot("missing-sidecar-phone")
        cancel()
        expect(btn("备份详情与恢复")).to_be_focused()
        page.get_by_label("备份类型").select_option("scheduled")
        press("备份详情与恢复")
        press("恢复备份")
        expect(page.locator("dialog[open]")).to_contain_text("定时备份")
        expect(page.locator("dialog[open]")).to_contain_text("→ _lastexit_")
        cancel()
        assert len(get("activity")["jobs"]) == 2
        assert get("overview")["host"]["playerCount"] == 3

        # A stale consent must not become valid again when the roster changes back.
        size(1366, 850)
        stage = "unknown"

        def roster(route):
            reply = route.fetch().json()
            host = reply["data"]["host"]
            if stage == "unknown":
                host.update(playerCount=None, players=None)
            elif stage == "different":
                host["players"][0]["id"] = "demo:player-999998"
            route.fulfill(json=reply)

        page.route("**/api/overview", roster)
        page.route("**/api/refresh", roster)
        nav("总览")
        # Hash navigation keeps the previous overview in memory until the next poll.
        page.reload(wait_until="load")
        expect(page.locator(".metric-line").first).to_contain_text("—")

        def refresh_roster(value):
            nonlocal stage
            stage = value
            with page.expect_response(lambda r: r.url == url + "/api/overview"):
                page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
            expect(page.locator(".metric-line").first).to_contain_text("—" if value == "unknown" else "3")

        for start, changed in [("unknown", "normal"), ("normal", "different")]:
            refresh_roster(start)
            press("停止")
            expect(btn("确认停止")).to_be_enabled()
            refresh_roster(changed)
            see("在线人数或玩家名单已变化")
            expect(btn("确认停止")).to_be_disabled()
            shot("roster-" + start)
            refresh_roster(start)
            expect(btn("确认停止")).to_be_disabled()
            press("取消")
        assert len(get("activity")["jobs"]) == 2
        assert get("overview")["host"]["state"] == "running"
        print("PASSED trend choices, recovery preflight and changing roster")

    elif name == "idle":
        # Render a synthetic scheduled-check result. No backup endpoint is called.
        before = get("activity")["jobs"]
        skipped = "2026-12-25T03:05:42.000Z"

        checking = True
        job = dict(
            id=str(uuid.uuid4()), label="定时检查", action="backup", origin="timer", state="running",
            createdAt=skipped, finishedAt=None, steps=[], message=""
        )
        result = "空服无变化，未请求游戏保存"
        page.route("**/api/jobs/" + job["id"], lambda route: route.fulfill(json={
            "data": dict(job, state="succeeded", finishedAt=skipped, backupSkipped=True, message=result)
        }))

        def idle_world(route):
            reply = route.fetch().json()
            data = reply["data"]
            data["host"].update(playerCount=0, players=[])
            if checking:
                data["pending"] = [job]
                data["feed"].insert(0, dict(
                    id=job["id"], at=skipped, kind="backup", label="定时检查进行中", job=job
                ))
            data.update(
                lastBackup="2026-12-25T02:05:42.000Z",
                lastBackupSkippedAt=skipped,
                nextBackup="2026-12-25T04:05:42.000Z",
            )
            route.fulfill(json=reply)

        def check_width():
            assert page.evaluate(
                "() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1"
            ), (page.url, page.viewport_size)

        page.route("**/api/overview", idle_world)
        page.route("**/api/refresh", idle_world)
        page.reload(wait_until="load")
        disp(page.get_by_text("下次检查").first)
        # A quiet result should leave the overview, but an already-open sheet must settle.
        page.locator(".recent .event").filter(has_text="定时检查进行中").click()
        disp(page.get_by_text("关闭此窗口后，任务仍会继续。"))
        checking = False
        page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        expect(page.get_by_text(result)).to_be_visible(timeout=16000)
        expect(page.locator(".recent")).not_to_contain_text("定时检查")
        page.keyboard.press("Escape")
        for w, h in [(1440, 900), (820, 1100), (390, 844), (320, 700)]:
            size(w, h)
            nav("存档")
            disp(txt("已跳过定时备份"))
            disp(page.get_by_text("检查时无人在线").first)
            disp(page.get_by_text("下次检查").first)
            disp(page.get_by_text("上次备份").first)
            disp(page.locator(f'time[datetime="{skipped}"]'))
            check_width()
            shot(f"idle-saves-{w}")
            nav("服务器")
            disp(page.get_by_text("空服且存档未变，已跳过定时备份").first)
            check_width()
            nav("设置")
            disp(page.get_by_text("手动备份和停服保护不受影响").first)
            check_width()
        skipped = None
        page.reload(wait_until="load")
        disp(page.locator(".preferences input[type=number]").first)
        nav("存档")
        disp(page.get_by_text("下次检查").first)
        expect(txt("已跳过定时备份")).to_have_count(0)
        assert get("activity")["jobs"] == before
        print("PASSED quiet activity, open job detail, idle backup notice, actual backup, next check and narrow layouts")

    elif name == "additions":

        def stable_files():
            return {
                member.relative_to(state): (
                    member.stat().st_mtime_ns,
                    hashlib.sha256(member.read_bytes()).hexdigest(),
                )
                for folder in ["world", "archives"]
                for member in (state / folder).rglob("*")
                if member.is_file()
            }

        def fits(tab):
            assert tab.evaluate(
                """() => [document.documentElement, ...document.querySelectorAll('dialog[open],.pf-check,.notification-center,.restore-check')].every(x => x.scrollWidth <= x.clientWidth+1)"""
            ), tab.url

        # Browser notifications stay inside this test page, including the opt-in confirmation.
        page.evaluate("""() => {
          window.__alerts = []
          window.Notification = class {
            static permission = 'default'
            static async requestPermission() { return this.permission='granted' }
            constructor(title,options) { window.__alerts.push([title,options.body]) }
          }
        }""")
        before = stable_files()
        assert len(before) >= 6
        first = get("overview")
        nav("存档")
        press("备份详情与恢复")
        see("尚无演练记录")
        run("开始演练")
        expect(page.locator(".rehearsal-status")).to_contain_text("文件还原通过")
        see("3 个文件")
        shot("drill")
        data = get("storage")["backups"][0]["rehearsal"]
        assert data["passed"] and data["matches"] and data["files"] == 3
        assert not list((state / "archives").glob(".rehearse-*"))
        assert stable_files() == before
        assert get("overview")["host"]["pid"] == first["host"]["pid"]
        for width in (390, 320):
            size(width, 844)
            fits(page)
            page.locator(".restore-check").scroll_into_view_if_needed()
            shot(f"drill-{width}")
        cancel()
        size(1536, 1024)

        press("告警通知")
        press("通知设置与记录")
        see("暂无异常与恢复记录")
        assert page.url.endswith("/settings/alerts")
        press("开启本机通知")
        disp(btn("关闭本机通知"))
        assert len(page.evaluate("window.__alerts")) == 1
        original = first["settings"]["value"]["lowDiskGB"]
        for threshold in (10240, original):
            press("面板与策略")
            page.get_by_label("磁盘空间告警").fill(str(threshold))
            press("预览更改")
            run("保存设置")
            press("异常通知")
            expected = 2 if threshold == original else 1
            expect(page.locator(".notice-log > div")).to_have_count(expected)
            expect(page.locator(".notice-log > div").first).to_contain_text(
                "已解除" if expected == 2 else "异常"
            )
            page.wait_for_function("count=>window.__alerts.length===count", arg=expected + 1)
            press("刷新状态")
            expect(btn("刷新状态")).to_be_enabled()
            assert len(get("overview")["alerts"]["history"]) == expected
        assert "提醒解除" in page.evaluate("window.__alerts.at(-1)[1]")
        press("关闭本机通知")
        assert get("overview")["alerts"]["active"] == []
        shot("alerts")
        for width in (390, 320):
            size(width, 844)
            fits(page)
            assert page.locator(".tabs").evaluate("""tabs => {
                const button = tabs.querySelector('button[aria-pressed="true"]')
                const rail = getComputedStyle(tabs, '::after')
                return Math.abs(parseFloat(rail.translate) - button.offsetLeft) <= 1 &&
                       Math.abs(parseFloat(rail.width) - button.offsetWidth) <= 1
            }"""), f"Tab indicator still at previous viewport width ({width})"
            shot(f"alerts-{width}", True)
        size(1536, 1024)

        nav("客户端")
        see("已同步")
        profile = savefile(link("下载").first, "profile.r2z")
        folder = cap / "friend"
        folder.mkdir()
        manifest = folder / "export.r2x"
        with zipfile.ZipFile(profile) as src:
            manifest.write_bytes(src.read("export.r2x"))
        direct = folder / "BepInEx" / "plugins" / "ZhuguangDirect" / "ZhuguangDirect.dll"
        direct.parent.mkdir(parents=True)
        direct.write_text("inert test fixture", encoding="ascii")
        press("入服体检")
        disp(btn("下载离线体检工具"))
        target = page.locator("#pf-target").inner_text()
        assert target == "0.10.35.29659", target
        page.locator("#pf-game").fill(target)
        page.locator("#pf-file").set_input_files(profile)
        expect(page.locator("#pf-status")).to_contain_text("已匹配 10 / 10")
        expect(page.locator("#pf-status")).to_contain_text("仅核对档案包")
        page.locator("#pf-file").set_input_files(manifest)
        expect(page.locator("#pf-status")).not_to_contain_text("仅核对档案包")
        expect(page.locator("#pf-status")).to_contain_text("已匹配 10 / 10")
        expect(page.locator("#pf-results")).to_contain_text("未核实")
        page.locator("#pf-folder").set_input_files(folder)
        expect(page.locator("#pf-status")).to_contain_text("清单与所选检查项一致")
        expect(page.locator("#pf-results")).to_contain_text("已找到")
        shot("friend-ready")
        tool = savefile(btn("下载离线体检工具"), "friend.html")
        exported = tool.read_text(encoding="utf-8")
        assert "演示清单" in exported and "ServerPassword" not in exported and "http://" not in exported
        page.locator("#pf-paste summary").click()
        example = "xiaoye97-BepInEx-5.4.11\nnebula-NebulaMultiplayerMod-0.9.27 false\nExample-Extra-1.0.0"
        page.locator("#pf-text").fill(example)
        press("开始体检")
        for label in ("版本冲突", "禁用", "缺失", "多余项"):
            expect(page.locator("#pf-results")).to_contain_text(label)
        shot("friend-conflicts")
        for width in (390, 320):
            size(width, 844)
            fits(page)
            page.locator("#pf-status").scroll_into_view_if_needed()
            shot(f"friend-{width}")
        cancel()
        offline = page.context.browser.new_context(
            offline=True, locale="zh-CN", viewport={"width": 1152, "height": 920}
        )
        try:
            friend = offline.new_page()
            watch(friend)
            urls = []
            friend.on("request", lambda req: urls.append(req.url))
            friend.goto(tool.as_uri(), wait_until="load")
            expect(friend.locator("#pf-target")).to_have_text(target)
            friend.locator("#pf-game").fill(target)
            friend.locator("#pf-file").set_input_files(profile)
            expect(friend.locator("#pf-status")).to_contain_text("仅核对档案包")
            expect(friend.locator("#pf-status")).to_contain_text("已匹配 10 / 10")
            expect(friend.locator("#pf-results")).to_contain_text("未核实")
            friend.locator("#pf-folder").set_input_files(folder)
            expect(friend.locator("#pf-status")).to_contain_text("清单与所选检查项一致")
            friend.screenshot(path=cap / "offline.png", full_page=True)
            friend.locator("#pf-game").fill("0.10.21.12345")
            expect(friend.locator("#pf-results")).to_contain_text("版本冲突")
            friend.locator("#pf-clear").click()
            expect(friend.locator("#pf-game")).to_have_value("")
            folder_missing = cap / "incomplete"
            folder_missing.mkdir()
            (folder_missing / "export.r2x").write_bytes(manifest.read_bytes())
            friend.locator("#pf-folder").set_input_files(folder_missing)
            expect(friend.locator("#pf-results")).to_contain_text("缺失")
            friend.locator("#pf-direct").uncheck()
            expect(friend.locator("#pf-status")).to_contain_text("待确认")
            friend.locator("#pf-game").fill(target)
            expect(friend.locator("#pf-status")).to_contain_text("清单与所选检查项一致")
            friend.locator("#pf-paste summary").click()
            friend.locator("#pf-text").fill(example)
            friend.locator("#pf-run").click()
            expect(friend.locator("#pf-results")).to_contain_text("版本冲突")
            friend.set_viewport_size({"width": 360, "height": 800})
            fits(friend)
            friend.screenshot(path=cap / "offline-mobile.png", full_page=True)
            friend.locator("#pf-text").fill("<img src=x onerror=alert(1)>")
            friend.locator("#pf-run").click()
            expect(friend.locator("#pf-results")).to_be_hidden()
            assert not friend.locator("img").count()
            assert urls == [tool.as_uri()], urls
        finally:
            offline.close()
        assert stable_files() == before
        assert get("overview")["host"]["playerCount"] == first["host"]["playerCount"]

    elif name == "channels":
        # Browser prompts and pop-ups stay inside this pair of disposable tabs.
        forbidden = []
        page.context.on(
            "request",
            lambda r: forbidden.append(r.method)
            if not r.url.startswith((url + "/", "data:", "blob:")) or r.url.endswith("/api/notifications")
            else None,
        )
        page.context.add_init_script("""(() => {
           window.__notices=[]
           window.__permission='denied'
           window.Notification=class {
             static get permission(){return window.__permission}
             static async requestPermission(){return window.__permission}
             constructor(_,options){
               if(window.__permission!=='granted') throw new Error('Permission required')
               window.__notices.push(options.body)
             }
           }
        })()""")
        page.goto(url + "/#/settings/alerts")
        page.reload()
        disp(btn("开启本机通知"))
        press("开启本机通知")
        see("未获通知权限")
        assert not page.evaluate("window.__notices")
        assert not any(t in body() for t in ["机器人", "Webhook", "群通知"])

        def threshold(value):
            press("面板与策略")
            page.get_by_label("磁盘空间告警").fill(str(value))
            press("预览更改")
            run("保存设置")
            press("异常通知")

        original = get("overview")["settings"]["value"]["lowDiskGB"]
        threshold(10240)
        see("1 项异常未解除")
        expect(page.locator(".notice-log > div")).to_have_count(1)
        assert not page.evaluate("window.__notices")
        threshold(original)
        see("当前无异常")
        press("异常")
        expect(page.locator(".notice-log > div")).to_have_count(1)
        expect(page.locator(".notice-log .alert-type")).to_have_text("异常")
        press("已解除")
        expect(page.locator(".notice-log .alert-type")).to_have_text("已解除")
        press("全部")
        expect(page.locator(".notice-log > div")).to_have_count(2)
        page.evaluate("window.__permission='granted'")
        press("开启本机通知")
        press("测试本机提醒")
        see("已请求显示本机提醒")
        assert len(page.evaluate("window.__notices")) == 2
        assert "本机测试" in page.evaluate("window.__notices.at(-1)")
        other = page.context.new_page()
        watch(other)
        other.goto(url + "/#/settings/alerts")
        other.evaluate("window.__permission='granted';window.dispatchEvent(new Event('focus'))")
        disp(other.get_by_role("button", name="关闭本机通知"))
        expect(other.locator(".notice-log > div")).to_have_count(2)
        assert not other.evaluate("window.__notices")
        for value, expected in ((10240, 3), (original, 4)):
            threshold(value)
            for tab in [page, other]:
                expect(tab.locator(".notice-log > div")).to_have_count(expected, timeout=15000)
            page.wait_for_function(
                "n=>JSON.parse(localStorage.getItem('dyson.delivered-notices.v1')||'[]').length===n",
                arg=expected - 2,
            )
            assert sum(len(tab.evaluate("window.__notices")) for tab in (page, other)) == expected
        press("关闭本机通知")
        disp(other.get_by_role("button", name="开启本机通知"))
        other.close()
        page.reload()
        disp(btn("开启本机通知"))
        expect(page.locator(".notice-log > div")).to_have_count(4)
        assert not page.evaluate("window.__notices")
        assert set(get("overview")["alerts"]) == {"active", "history"}
        shot("notice-history", True)
        for w in (390, 320):
            size(w, 844)
            assert page.evaluate("()=>document.documentElement.scrollWidth===innerWidth")
            shot("notice-history-" + str(w), True)
        page.locator(".notice-log .event-link").first.click()
        expect(page.locator("main h1")).to_have_text("服务器")
        assert not forbidden, forbidden
        print(
            "PASSED local alerts, denial, test notice, two-tab coalescing, filters, opt-out and no network destinations"
        )

    elif name == "motion":
        # The console and portal render the same industrial globe.
        industrial_frame = run_path(str(Path(__file__).with_name("check-voyage.py")))["industrial_frame"]

        def motion_frame():
            return page.locator(".sky-plane canvas.traffic").evaluate("""canvas=>{
                const probe=new OffscreenCanvas(canvas.width,canvas.height);
                const reader=probe.getContext("2d",{willReadFrequently:true});
                reader.drawImage(canvas,0,0);
                const d=reader.getImageData(0,0,canvas.width,canvas.height).data;
                let pixels=0, sum=0
                for(let i=3;i<d.length;i+=4){
                    if(d[i]>0){pixels++; sum=(sum+Math.imul(i,d[i]))>>>0}
                }
                return {width:canvas.width,height:canvas.height,pixels,sum}
            }""")

        def shell_mask():
            # Only count opaque pieces of the shell. Exclude the star, its
            # corona and the separate layer carrying ships and navigation lights.
            return page.locator(".sky-plane .station canvas").evaluate("""c=>{
                const n=160, probe=new OffscreenCanvas(n,n);
                const g=probe.getContext('2d',{willReadFrequently:true});
                g.drawImage(c,0,0,n,n);
                const pixels=g.getImageData(0,0,n,n).data;
                let mask=''
                for(let j=0;j<n;j++)for(let i=0;i<n;i++){
                    if((i/n-.5)**2+(j/n-.5)**2<.055)continue;
                    mask+=pixels[4*(j*n+i)+3]>192?'1':'0'
                }
                return mask
            }""")

        def earth_frame():
            world = page.locator(".planet-layer canvas")
            if page.locator(".hero-sky[data-view=section]").count():
                expect(world).to_be_hidden()
                return None
            disp(world)
            return world.evaluate("""c=>{
                const g=new OffscreenCanvas(260,82).getContext("2d",{willReadFrequently:true});
                g.drawImage(c,0,0,260,82);
                const d=g.getImageData(0,0,260,82).data;
                let pixels=0,sum=0;
                for(let i=0;i<d.length;i+=4) if(d[i+3]>130){
                    if(d[i+2]>35) pixels++;
                    sum=(sum+Math.imul(17*d[i]+7*d[i+1]+d[i+2],i+1))>>>0;
                }
                return {pixels,sum}
            }""")

        def dock_frame():
            deck = page.locator(".dockside")
            if page.locator(".hero-sky[data-view=section]").count():
                expect(deck).to_be_hidden()
                return None
            disp(deck)
            globe = industrial_frame(deck)
            assert not globe["faults"], (globe["renderer"], globe["faults"])
            frames = globe["pixels"]
            for route in ("arrival", "transfer"):
                ship = deck.locator(".assembly-lights .cargo-hop." + route)
                frames[route] = ship.evaluate("el => getComputedStyle(el).transform")
            return frames

        def check_scene_motion(running):
            dock = dock_frame()
            world = earth_frame()
            start = shell_mask()
            a, b = read_two()
            if world is not None:
                after = earth_frame()
                assert min(world["pixels"],after["pixels"])>400, ("empty earth",world,after)
                assert (world["sum"]!=after["sum"]) == running, ("earth motion",running,world,after)
            end = shell_mask()
            if dock is not None:
                after_dock = dock_frame()
                assert after_dock is not None
                changes = {key: value != after_dock[key] for key, value in dock.items()}
                # The arriving ship can dwell. The transfer keeps moving.
                assert all(moved == running for key, moved in changes.items()
                           if not running or key != "arrival"), ("dock", running, changes)
                print("Dock", running, changes)
            changed = sum(i!=j for i,j in zip(start,end))
            assert start.count("1")>1800, "shell did not render"
            assert (a["sum"]!=b["sum"]) == running, "traffic state mismatch"
            assert (changed>=35 if running else changed==0), ("collector motion",running,changed)
            print(f"Shell mask running={running} changed={changed} samples={len(start)}")

        def read_two():
            first = motion_frame()
            page.wait_for_timeout(380)
            second = motion_frame()
            assert first["pixels"] > 500
            return first, second

        disp(page.locator(".hero-sky canvas.traffic"))
        if page.evaluate("document.fullscreenEnabled"):
            press("进入全屏")
            disp(btn("退出全屏"))
            assert page.evaluate("document.fullscreenElement === document.documentElement")
            press("退出全屏")
            disp(btn("进入全屏"))
            assert page.evaluate("!document.fullscreenElement")
        shell = page.locator(".station canvas").element_handle()
        page.wait_for_timeout(500)
        trend()
        shot("overview-hover")
        press("管理员菜单")
        switch = page.get_by_role("switch", name="星图动效")
        expect(switch).to_be_checked()
        shot("profile")
        check_scene_motion(True)
        switch.click()
        expect(switch).not_to_be_checked()
        check_scene_motion(False)
        page.keyboard.press("Escape")
        # Explicit camera controls stay available with automatic motion paused.
        original = shell_mask()
        dial = btn("旋转戴森球")
        dial.press("ArrowRight")
        assert sum(i!=j for i,j in zip(original,shell_mask()))>=150, "keyboard dial"
        dial.press("Home")
        assert shell_mask() == original, "camera reset"
        box = dial.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + box["width"] * .16, y, steps=6)
        page.mouse.up()
        assert sum(i!=j for i,j in zip(original,shell_mask()))>=150, "drag dial"
        check_scene_motion(False)
        nav("玩家")
        disp(page.locator(".module-heading .orbit-target"))
        check_scene_motion(False)
        assert shell.evaluate("el=>el===document.querySelector('.station canvas')")
        nav("总览")
        disp(dial)
        page.reload()
        disp(page.locator(".hero"))
        press("管理员菜单")
        expect(switch).not_to_be_checked()
        switch.click()
        expect(switch).to_be_checked()
        page.keyboard.press("Escape")
        page.emulate_media(reduced_motion="reduce")
        press("管理员菜单")
        expect(switch).to_be_disabled()
        expect(switch).not_to_be_checked()
        check_scene_motion(False)
        page.keyboard.press("Escape")
        page.emulate_media(reduced_motion="no-preference")
        page.evaluate("""() => {
            Object.defineProperty(navigator,"clipboard",{value:{writeText: async (text) => {window.__copyTest=text}}})
        }""")
        press("复制星团种子 12345678")
        see("已复制星团种子 12345678")
        assert page.evaluate("() => window.__copyTest") == "12345678"
        page.wait_for_timeout(350)
        size(390, 844)
        expect(page.locator(".hero .dockside")).to_be_hidden()
        press("展开菜单")
        disp(switch)
        shot("small-menu")
        switch.click()
        expect(switch).not_to_be_checked()
        press("收起菜单")
        trend()
        shot("mobile-hover")
        assert not problems, problems
        # Login and the main star map share the same preference.
        press("展开菜单")
        press("退出登录")
        disp(btn("进入演示环境"))
        expect(switch).not_to_be_checked()
        viewports = [(390,844,"-portrait"),(768,1024,"-portrait"),(1389,1311,"-square"),
                     (2560,1080,"-wide"),(1280,640,"-wide"),(800,520,"-square"),
                     (1024,576,""),(667,375,""),(1659,948,"")]
        for w, h, suffix in viewports:
            size(w, h)
            if w <= 660 or h <= 519 or w / h <= 7 / 8:
                expect(page.locator(".gate .dockside")).to_be_hidden()
            else:
                dock_frame()
            page.wait_for_function(
                """file=>{const img=document.querySelector('.gate-sky img')
                return img.complete && img.naturalWidth>0 && img.currentSrc.endsWith(file)}""",
                arg="/sunrise"+suffix+".webp"
            )
            assert page.evaluate("""()=>{
                const form = document.querySelector('.gate-form').getBoundingClientRect();
                const button = document.querySelector('.gate-submit').getBoundingClientRect();
                const world = document.querySelector('.orbital-field').getBoundingClientRect();
                if (world.width) {
                    const dx = Math.max(0, world.left + world.width / 2 - button.right);
                    const dy = Math.max(0, world.top + world.height / 2 - button.bottom);
                    if (Math.hypot(dx,dy) < world.width * .461 + 12) return false;
                }
                return form.top > document.querySelector('.gate-header').getBoundingClientRect().bottom &&
                       form.bottom < document.querySelector('.gate-footer').getBoundingClientRect().top &&
                       document.documentElement.scrollWidth <= innerWidth &&
                       document.documentElement.scrollHeight <= innerHeight
            }"""), (w,h)
        check_scene_motion(False)
        switch.click()
        expect(switch).to_be_checked()
        check_scene_motion(True)
        page.emulate_media(reduced_motion="reduce")
        expect(switch).not_to_be_checked()
        check_scene_motion(False)
        page.emulate_media(reduced_motion="no-preference")
        expect(switch).to_be_checked()
        press("进入演示环境")
        disp(page.locator(".hero"))
        expect(page.locator(".gate-sky")).to_have_count(0)
        check_scene_motion(True)
        nav("玩家")
        disp(page.locator(".module-heading .orbit-target"))
        check_scene_motion(True)
        press("进出记录")
        expect(btn("进出记录")).to_have_attribute("aria-pressed", "true")
        nav("设置")
        disp(btn("设置历史"))
        check_scene_motion(True)
        assert not problems, problems
        print("PASSED login, orbital motion, rotating Earth, fullscreen, user preference, seed and reduced motion")


def main():
    if not __debug__:
        raise SystemExit("Run without -O so assertions are enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", choices=SCENARIOS, action="append")
    parser.add_argument("--report", type=Path, help="New local folder to retain fixture evidence")
    parser.add_argument(
        "--site",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Local build or installed package root",
    )
    parser.add_argument("--chromium", type=Path, help="Known local Chromium executable")
    parser.add_argument("--disable-webgl", action="store_true", help="Exercise the Canvas fallback")
    args = parser.parse_args()
    site = args.site.resolve()
    for file in ["dist/server/index.js", "dist/web/index.html", "node_modules/fastify/package.json"]:
        if not (site / file).is_file():
            raise SystemExit(f"Build or install the panel first. Missing {file}")
    with tempfile.TemporaryDirectory(prefix="dyson-ui-") as tmp, sync_playwright() as driver:
        directory = Path(tmp)
        if args.report:
            directory = args.report.resolve()
            directory.mkdir()
        # Use the native driver for WebGL checks. Headless Chromium otherwise
        # runs SwiftShader and reports stalls on the test's canvas reads.
        flags = ["--enable-gpu"]
        if sys.platform == "win32":
            flags.append("--use-angle=d3d11")
        browser = driver.chromium.launch(
            args=["--disable-webgl"] if args.disable_webgl else flags,
            headless=True, executable_path=str(args.chromium.resolve()) if args.chromium else None
        )
        try:
            print("Chromium", browser.version, flush=True)
            for name in args.only or SCENARIOS:
                print("Checking", name, flush=True)
                scenario(name, browser, directory, site)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
