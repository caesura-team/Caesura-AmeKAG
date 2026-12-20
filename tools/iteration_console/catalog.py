"""Read the checked-in Chinese roadmap. Only short display labels live here."""

from hashlib import sha256
from graphlib import TopologicalSorter, CycleError
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
PLANS = (
    "2026-12-14-001-studio-production-roadmap.md",
    "2026-12-14-002-studio-delivery-backlog.md",
    "2026-12-14-003-studio-engineering-acceptance.md",
)

# Each line gives the short sprint heading and its task labels, in ID order.
LABELS = {
    "S01": "基线与故障定位|梳理首次创作与导出全流程|统一错误提示与恢复入口|建立三类交付包清单|定位 Windows 联接超时与日志缺口|冻结双结局短篇与兼容样本",
    "S02": "稳定性与交付|改善草稿与外部修改冲突|复验分栏、输入法与焦点恢复|补齐文件冲突和启动回归|建立分平台单项验证入口|评审补丁与发版范围",
    "S03": "独立安装与升级|启动中心与工程重定位|离线工具体检页|校验工具链与协议兼容性|统一安装包与升级回退|离线安装与卸载复验",
    "S04": "首次创作与布局|图形化新建向导|三种工作区预设与重置|统一项目入口与副本语义|素材导入与重名处理|压力数据与首次创作走查",
    "S05": "工程级导航|文稿快照与坐标映射|跨章定义与引用跳转|统一语义和位置模型|增量索引与请求取消|大型工程和跨宿主对照",
    "S06": "批量编辑与恢复|跨文件重命名预览|共享操作与整组撤销|多文件编辑预检|批量提交与中断恢复|批量写入故障注入",
    "S07": "场景与属性|统一舞台坐标和选中行为|多选、对齐与吸附|绑定真实帧和源码版本|属性写回与画面复现|舞台与源码往返验收",
    "S08": "导出与作品身份|构建中心与能力提示|导出状态与任务恢复|隔离游戏身份与存档|冻结输入并校验成品|双端交付与冷读档",
    "S09": "试用与交接|复查首用路径与键盘操作|复盘首次作者反馈|逐平台验证安装与升级|独立玩家交接|汇总试用与外部证据",
    "S10": "候选与回退|修复创作阻塞并冻结帮助|发布页与迁移说明|安装失败与回退演练|最终候选与完整回归|独立评审与发版决策",
    "G14": "剧情图与角色|增量剧情分析|跨章节点编排|角色和资源映射|批量台词与角色预设",
    "G15": "多轨演出|局部演出编译|多轨关键帧编辑器|跨端动画插值|镜头与演出预设",
    "G16": "游戏界面|主题与布局规则|可视化 UI 组件树|存读档与皮肤升级|游戏界面模板",
    "G17": "调试与路线测试|可恢复运行快照|状态差异与回退|自动路线探索|性能分析面板",
    "G18": "跨平台交付|作者游戏原生安装包|发布中心与签名状态|移动端构建与 Web 更新|远程构建与差分升级",
    "G19": "团队制作|台词标识与翻译迁移|配音匹配与波形|场景差异与团队交接|只读插件 SDK",
    "G20": "完整项目验收|制作完整示范作品|旧工程和存档迁移|跨平台作品试用|发布资料与维护交接",
}
GATES = ["首次作者试用", "独立 Windows 播放", "Apple 签名与公证", "作品与素材授权", "移动设备与可选 SDK"]


class PlanError(ValueError):
    pass


def fingerprint(obj):
    return sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def paths(root):
    return [root / "docs/plans" / name for name in PLANS]


def _plain(text):
    return re.sub(r"\[([^\]]+)]\([^)]+\)", r"\1", text).replace("**", "").replace(chr(96), "").strip()


def _rows(lines):
    for line in lines:
        if line.startswith("| "):
            yield [_plain(cell) for cell in line.strip().strip("|").split("|")]


def read_plan(root: Path):
    try:
        files = [p.read_text(encoding="utf-8-sig") for p in paths(root)]
        road, backlog, manual = [s.splitlines() for s in files]
        groups = []
        items = []
        sections = {r[0]: r for r in _rows(road)}
        first_week = [r for r in _rows(backlog) if re.fullmatch("D[1-5]", r[0]) and len(r) == 4]
        current = None
        for line in backlog:
            m = re.match(r"^#{2,3} (S\d\d|v\d\.\d) · (.+?) · (.+)$", line)
            if m:
                key, part, end = m.groups()
                overview = sections[key]
                near = key.startswith("S")
                code = key if near else "G" + key[1:].replace(".", "")
                if near and part != overview[1]:
                    raise PlanError(f"{code} 周次与路线图不符")
                current = dict(
                    id=code,
                    title=LABELS.get(code, end if near else part).split("|")[0],
                    fullTitle=end if near else part,
                    period=part if near else end,
                    milestone=("v1.2.2" if code <= "S02" else "v1.3.0") if near else key,
                    goal=overview[2],
                    entry="" if near else overview[3],
                    gate=overview[-1],
                )
                if code == "S01":
                    current["days"] = first_week
                groups.append(current)
            elif current and line.startswith("**相关入口**"):
                current["entry"] = _plain(line).removeprefix("相关入口").strip()
            elif current and line.startswith("**本轮验收**"):
                current["gate"] = _plain(line).removeprefix("本轮验收").strip()
            elif re.match(r"^\| [SG]\d", line):
                key, priority, role, estimate, deps, work, test = next(_rows([line]))
                if not current or not re.fullmatch(current["id"] + r"-[1-9]\d*", key):
                    raise PlanError(f"{key} 的任务编号与轮次不符")
                labels = LABELS.get(current["id"], "").split("|")
                index = int(key.split("-")[1])
                if (
                    not work
                    or not test
                    or role not in ("A", "B", "Q")
                    or not re.fullmatch(r"P[012]", priority)
                    or not re.fullmatch(r"\d+(?:–\d+)?", estimate)
                ):
                    raise PlanError(f"{key} 字段不完整")
                items.append(
                    dict(
                        kind="task",
                        id=key,
                        title=labels[index] if index < len(labels) else work[:28],
                        group=current["id"],
                        role=role,
                        priority=priority,
                        effort=estimate + (" 人日" if key.startswith("S") else " 人周"),
                        deps=[] if deps == "无" else deps.split("、"),
                        description=work,
                        accept=test,
                    )
                )
        for r in _rows(manual):
            if re.match(r"T\d\d ", r[0]):
                key, title = r[0].split(" ", 1)
                items.append(
                    dict(
                        id=key,
                        kind="test",
                        title=title,
                        description=r[1],
                        accept=r[2],
                        reference=r[3],
                        deps=[],
                    )
                )
        for r in _rows(road):
            if re.fullmatch(r"X\d+", r[0]):
                items.append(
                    dict(
                        id=r[0],
                        kind="gate",
                        title=GATES[int(r[0][1:]) - 1],
                        description=r[1],
                        accept=r[2],
                        reference=r[3],
                        deps=[],
                    )
                )
        graph = {i["id"]: i["deps"] for i in items}
        if any(not any(i.get("group") == g["id"] for i in items) for g in groups):
            raise PlanError("轮次没有任务")
        if len(graph) != len(items) or len(groups) != len(set(g["id"] for g in groups)):
            raise PlanError("编号重复")
        expected = {f"{g}-{j}" for g, labels in LABELS.items() for j in range(1, len(labels.split("|")))}
        expected.update(f"T{j:02}" for j in range(1, 15))
        expected.update(f"X{j}" for j in range(1, 6))
        if expected - graph.keys() or set(LABELS) - {g["id"] for g in groups}:
            raise PlanError("计划不完整，请检查任务表、里程碑和验收项")
        for item in items:
            deps = item["deps"]
            if len(set(deps)) != len(deps) or any(d not in graph or d[0] not in "SG" for d in deps):
                raise PlanError(f"{item['id']} 的依赖无效")
            item["digest"] = fingerprint(item)
        order = tuple(TopologicalSorter(graph).static_order())
        return dict(hash=fingerprint(files), groups=groups, items=items, order=order)
    except (OSError, IndexError, KeyError, UnicodeError, CycleError, ValueError) as error:
        raise PlanError(f"迭代计划读取失败，请检查三份计划文件与依赖。{error}") from error
