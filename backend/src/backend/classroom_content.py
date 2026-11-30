"""Original instructional material for the acceptance demo."""

CHAPTERS = (
    ("requirements", "需求与建模", (
        ("stakeholders", "利益相关者", "找出影响系统或受系统影响的人和组织，并记录每方目标。", "只访问最后签字的人。", "目标"),
        ("scope", "项目范围", "界定本次交付的边界，写清包含和排除的能力，给变更留出决策依据。", "把所有建议立即列为本期承诺。", "边界"),
        ("functional", "功能需求", "描述指定角色在具体条件下能够完成的业务行为。", "仅记录页面应当大气。", "行为"),
        ("quality", "质量属性", "用场景、响应和测量阈值定义性能或可用性要求。", "写成系统必须足够快。", "阈值"),
        ("story", "用户故事", "以角色、目标与业务价值描述一个可交付的需求切片。", "只给开发人员列数据库字段。", "价值"),
        ("acceptance", "验收准则", "给出可观察条件、触发动作及期望结果以供验收。", "把通过条件留给验收当天再定。", "结果"),
        ("usecase", "用例", "记录参与者为达成目标与系统交互的主流程与例外。", "把数据库表的所有字段画成参与者。", "参与者"),
        ("state", "状态机", "以状态、触发事件和守卫条件约束合法流转。", "允许评阅记录在任意状态互转。", "守卫"),
        ("domain", "领域模型", "标出业务对象、关系和不变量，建立统一词汇。", "把当前数据库的物理字段当全部业务概念。", "不变量"),
        ("traceability", "需求追踪", "建立需求、实现、测试和验收证据间的可查链接。", "只在演示时回忆有哪些需求。", "证据"),
    )),
    ("design", "架构与数据", (
        ("module", "模块化", "以清晰职责组织代码，隔离经常变化的实现。", "把所有业务规则写进同一个页面。", "职责"),
        ("contract", "接口契约", "明确请求、响应、错误以及版本兼容规则。", "只给接口取名，调用者自行猜测参数。", "兼容"),
        ("layer", "分层架构", "明确表示、应用和数据访问之间的依赖方向。", "让数据库事务直接依赖页面组件。", "依赖"),
        ("dependency", "依赖倒置", "让高层策略依赖抽象契约，便于替换具体适配器。", "让核心规则绑定某一家供应商的 SDK。", "抽象"),
        ("adr", "架构决策记录", "记录上下文、选项、决策与影响，便于复盘。", "只保留最终结论和一个截图。", "影响"),
        ("transaction", "数据库事务", "将需要共同成功的更新放入同一原子边界。", "出现部分成功时继续返回完整成功。", "原子"),
        ("idempotency", "幂等性", "使同一请求的有效重放不会产生额外业务副作用。", "用户多点一次按钮就创建一条新成绩。", "重放"),
        ("versioning", "乐观版本控制", "写入时检查客户端版本，发现过期后拒绝覆盖。", "直接用后到请求覆盖任何已有修改。", "版本"),
        ("snapshot", "不可变快照", "在发布或确认时冻结所依赖的规则和输入版本。", "调整当前评分量表后重写所有历史成绩。", "冻结"),
        ("audit", "审计轨迹", "追加记录操作者、时间、对象和必要的变更理由。", "发现问题时覆盖旧记录来消除冲突。", "操作者"),
    )),
    ("testing", "验证与演进", (
        ("verification", "验证（Verification）", "检查工作产品是否符合已经写明的规格。", "只问用户产品能否解决真实工作目标。", "规格"),
        ("validation", "确认（Validation）", "检查产品在目标使用场景中是否满足用户实际需要。", "只对照接口字段与既定规格。", "实际需要"),
        ("unit", "单元测试", "隔离具体单元并检查其行为与预期输出。", "所有用例都等生产环境才能运行。", "隔离"),
        ("integration", "集成测试", "执行跨组件真实协作，核对边界协议和状态传递。", "用两个全空的替身声称已经验证数据库。", "协作"),
        ("e2e", "端到端测试", "从用户入口走完整主流程并核对可见结果。", "只检查一个辅助函数返回真值。", "用户入口"),
        ("boundary", "边界值分析", "覆盖输入或状态的边界值，以及边界两侧相邻的情况。", "固定使用中间值并重复同一个用例。", "边界值"),
        ("regression", "回归测试", "重跑关键既有用例，发现新改动引起的行为退化。", "每改一次功能就删掉不再通过的旧测试。", "退化"),
        ("continuous", "持续集成", "让可重复的检查随变更运行并报告失败。", "仅在课程汇报前手动构建一次。", "变更"),
        ("monitoring", "运行观测", "用日志、指标与追踪定位运行时问题并保留上下文。", "只凭用户说变慢来判断每个服务的故障。", "上下文"),
        ("recovery", "备份与恢复", "定期备份并演练恢复，核对恢复后的数据与业务可用性。", "只创建备份文件而从未尝试恢复。", "演练"),
    )),
)

# Each edge expresses a concrete reading dependency. Edges point from prerequisite to topic.
EXTRA_EDGES = (
    ("stakeholders", "quality"), ("scope", "story"), ("functional", "acceptance"),
    ("quality", "acceptance"), ("story", "usecase"), ("usecase", "domain"),
    ("functional", "state"), ("state", "domain"), ("acceptance", "traceability"),
    ("domain", "module"), ("module", "contract"), ("module", "layer"),
    ("contract", "layer"), ("layer", "dependency"), ("dependency", "adr"),
    ("domain", "transaction"), ("contract", "idempotency"), ("transaction", "idempotency"),
    ("contract", "versioning"), ("transaction", "versioning"), ("versioning", "snapshot"),
    ("transaction", "snapshot"), ("versioning", "audit"), ("snapshot", "audit"),
    ("traceability", "verification"), ("stakeholders", "validation"),
    ("acceptance", "validation"), ("verification", "unit"), ("contract", "integration"),
    ("unit", "integration"), ("usecase", "e2e"), ("integration", "e2e"),
    ("quality", "boundary"), ("unit", "boundary"), ("state", "boundary"),
    ("boundary", "regression"), ("e2e", "regression"), ("unit", "continuous"),
    ("regression", "continuous"), ("continuous", "monitoring"), ("audit", "monitoring"),
    ("transaction", "recovery"), ("monitoring", "recovery"),
    ("stakeholders", "scope"), ("scope", "functional"), ("functional", "story"),
)

def questions(topic):
    key, title, right, wrong, keyword = topic
    return (
        (f"{key}-single", "single", f"关于「{title}」，哪一种做法符合这项原则？", [right, wrong], [right], right, 1),
        (f"{key}-multi", "multi", f"以下哪些做法能够落实「{title}」？", [wrong, right, f"在评审记录中说明「{keyword}」如何体现，并附能复查的示例。"], [right, f"在评审记录中说明「{keyword}」如何体现，并附能复查的示例。"], f"{right} 同时提供可复查的材料。", 2),
        (f"{key}-bool", "boolean", f"判断下列说法。落实「{title}」时，应当{wrong}", ["正确", "错误"], ["错误"], f"正确的做法是：{right}", 1),
        (f"{key}-fill", "blank", f"根据「{title}」的定义，填写讲义中的关键词：{right.replace(keyword, '____', 1)}", [], [keyword], f"关键词为「{keyword}」。{right}", 2),
    )
