---
doc_id: "REDLINE-FACTORY-V1"
title: "本厂渔轮齿轮与机身制造工艺红线卡 v1"
version: "1.0.0"
status: "draft_to_be_filled"           # draft_to_be_filled | active | deprecated
effective_date: "2026-12-15"
target_reel_types: ["spinning", "baitcasting"]  # 首期建议只保留 1 个主攻品类
owners:
  rd_lead: "<研发主管姓名>"
  process_lead: "<工艺/制造主管姓名>"
  quality_lead: "<品质/检测主管姓名>"

# 约束级别定义（供红军评审智能体与 MCP 规则引擎硬拦截使用）
severity_policy:
  HARD_STOP: "产线物理/设备能力红线。触发此项的建议禁止归入 L1/L2，必须拦截或降级为 L3（外协/新购设备）。"
  COST_GATE: "产线能做但显著推高成本/工时或拉低良率。归入 L2，并必须量化提醒成本与良率代价。"
  ADVISORY: "高风险工艺敏感区。允许采用，但必须在红军报告第四节强制列入 CAE 或首样实测验证项。"

# ==============================================================================
# 机读结构化阈值区（供 MCP/Python 脚本与《最小输入信息包》自动比对）
# 填写原则：所有数值必须填“量产稳定值（Cpk >= 1.33）”，切勿填手板极限或理论值！
# ==============================================================================
structured_limits:
  micro_module_gear:
    min_module_mm:
      cold_forging: null              # 例: 0.40（按本厂模具实测填写）
      cnc_hobbing: null               # 例: 0.30
      die_casting_zinc: null          # 例: 0.50
    min_topland_mm:
      cold_forging: null              # 例: 0.18（低于此值冷锻充型不满/易崩齿）
      cnc_hobbing: null               # 例: 0.12
    achievable_accuracy_grade:
      cold_forging_main_gear: "<待填，如 ISO 7-8 / JIS 4-5>"
      cnc_pinion_gear: "<待填，如 ISO 6-7 / JIS 3-4>"
    max_radial_runout_fr_um:
      cold_forging_main_gear: null    # 例: 25
      cnc_pinion_gear: null           # 例: 15
    micro_modification_capability:
      profile_crowning: false         # 是否具备齿廓修形能力
      lead_crowning_symmetric: false  # 是否具备齿向对称鼓形修形能力
      lead_crowning_asymmetric: false # 是否具备齿向不对称修形能力
      min_controllable_amount_um: null # 最小可稳定控制修形量（如 3–5 um）

  die_casting_and_cnc_machining:
    supported_housing_materials: []     # 例: ["ADC12", "AlSi9Cu3", "Mg-AZ91D", "PA66+CF"]
    bearing_bore_coaxiality_mm:
      single_setup_cnc: null          # 一夹多面精镗量产同轴度（如 0.012）
      two_setup_cnc: null             # 翻面二次装夹精镗同轴度（如 0.025）
    center_distance_tolerance_mm: null # 主副齿中心距量产公差 ±mm（如 0.015）
    axis_orientation_tolerance_mm:
      parallelism_baitcasting: null   # 水滴轮平行轴平行度公差（mm）
      perpendicularity_spinning: null # 纺车轮主副齿垂直度/偏置距公差（mm）
    die_casting_limits:
      min_draft_angle_outer_deg: null # 外观面最小拔模斜度（如 1.0）
      min_draft_angle_inner_deg: null # 内部加强筋/轴承座最小拔模斜度（如 1.5）
      min_wall_thickness_mm: null     # 压铸最小壁厚（如 1.2）
      stress_relief_annealing: false  # 压铸毛坯精镗前是否做去应力处理

  cold_forging_and_heat_treatment:
    cold_forging_materials: []           # 例: ["7075-T6", "6061-T6"]
    max_face_width_to_module_ratio: null # 冷锻齿宽/模数上限（过高易粘模/脱模拉伤）
    min_root_fillet_radius_mm: null      # 齿根最小过渡圆角（防模具崩角）
    pinion_materials: []                 # 例: ["C3604", "C3602", "SUS303", "SUS420J2"]
    surface_treatment:
      hard_anodizing_thickness_um_range: [null, null] # 如 [8, 15]
      anodizing_backlash_reduction_um: null           # 氧化膜导致的单侧齿厚增厚估算
      pinion_heat_treatment_runout_um: null           # 淬火后径跳增量上限

  assembly_and_inspection:
    shim_thickness_options_mm: []                     # 产线现有标准垫片规格，例: [0.02, 0.05, 0.10]
    selective_assembly_enabled: false                 # 产线是否支持按公差分组选配
    available_metrology:
      gear_measuring_center: false    # 是否有齿轮测量中心（测齿形/齿向/周节）
      double_flank_tester: false      # 是否有双面啮合综合检查仪
      cmm_3d: false                   # 是否有三坐标测量机（测机身轴承孔同轴度）
      nvh_anechoic_rig: false         # 是否有量化噪音/振动测试台架
---

# 本厂渔轮齿轮与机身制造工艺红线卡（v1）

> **填写说明**：本文件是「红军评审智能体」过滤外部竞品方案的唯一厂内标尺。请研发主管与工艺主管按**量产稳定水平（Cpk ≥ 1.33，而非手板极限）**填实数值；凡标注 `<待填>` 或 `null` 的字段，在正式评审前需补齐。

## 一、微模数齿轮加工与微观修形红线

| 红线编号 | 控制项 | 本厂量产边界（请填实测值） | 约束级别 | 超界后果 / 工程说明 |
| --- | --- | --- | --- | --- |
| `RL-GEAR-01` | 最小可稳定量产模数 | 冷锻：`___` mm / 滚齿：`___` mm | `HARD_STOP` | 低于下限易断刀、冷锻充型不满，齿根强度离散度大 |
| `RL-GEAR-02` | 最小齿顶厚（`min_topland`） | 冷锻：`___` mm / 滚齿：`___` mm | `HARD_STOP` | 过薄导致尖齿、冷锻飞边、热处理脆裂或运行崩齿 |
| `RL-GEAR-03` | 齿轮精度与径跳（`Fr`）上限 | 主齿：`___` μm / 小齿：`___` μm | `COST_GATE` | 径跳超差直接引发每转 1 次的周期性“咯噔”齿感 |
| `RL-GEAR-04` | 微观修形加工能力 | 齿廓：`有/无`；齿向：`对称/不对称/无`；最小可控量：`___` μm | `HARD_STOP` | 若无修形能力，竞品修形方案必须降级为 L3（外协或新购设备） |
| `RL-GEAR-05` | 表面粗糙度与齿面纹理 | 齿面 `Ra <= ___` μm | `ADVISORY` | 粗糙度偏高破坏油膜，空载出现持续性“沙沙声” |

## 二、压铸机身与二次 CNC 精镗公差链红线

| 红线编号 | 控制项 | 本厂量产边界（请填实测值） | 约束级别 | 超界后果 / 工程说明 |
| --- | --- | --- | --- | --- |
| `RL-CASE-01` | 前后轴承座同轴度极限 | 一夹多面：`___` mm / 翻面装夹：`___` mm | `HARD_STOP` | 同轴度 > 0.015 mm 时强行上小齿双轴承支撑，极易引发过定位卡滞 |
| `RL-CASE-02` | 主副齿中心距量产公差 | `±___` mm | `COST_GATE` | 中心距负偏导致咬死发涩，正偏导致侧隙过大与空程撞击 |
| `RL-CASE-03` | 轴线平行度 / 垂直度与偏置距 | 平行度：`___` mm / 垂直度：`___` mm | `HARD_STOP` | 轴线偏斜直接将啮合斑点推向齿端，触发边缘应力集中 |
| `RL-CASE-04` | 压铸拔模斜度与最小壁厚 | 外壁 `___`° / 内筋 `___`° / 最小壁厚 `___` mm | `HARD_STOP` | 突破拔模或壁厚下限会引发粘模、拉伤、内部缩孔及机身刚度不足 |
| `RL-CASE-05` | 压铸毛坯内应力释放 | 精镗前去应力：`有/无`；时效后变形量：`___` mm | `ADVISORY` | 忽略残余应力释放会导致首样顺滑、放置数周后轴承孔椭圆变形 |

## 三、冷锻模具、材料配对与热处理 / 表面处理红线

| 红线编号 | 控制项 | 本厂量产边界（请填实测值） | 约束级别 | 超界后果 / 工程说明 |
| --- | --- | --- | --- | --- |
| `RL-PROC-01` | 冷锻齿宽/模数比与齿根圆角 | `b/m <= ___`；最小齿根圆角 `R >= ___` mm | `HARD_STOP` | 超限会导致冷锻模具寿命骤降、脱模拉伤及回弹不可控 |
| `RL-PROC-02` | 主副齿异种材料配对禁区 | 允许配对：`___`；禁用配对：`___` | `HARD_STOP` | 错误配对在海水/高载下易引发黏着磨损、电偶腐蚀或早期点蚀 |
| `RL-PROC-03` | 硬质阳极氧化膜厚与侧隙补偿 | 膜厚：`___`–`___` μm；需预留法向减薄：`___` mm | `ADVISORY` | 未扣除氧化膜单边增厚量，装配后会出现侧隙归零、转动发紧 |
| `RL-PROC-04` | 小齿热处理淬火变形控制 | 淬火后径跳增量：`<= ___` μm；是否精磨/珩齿：`是/否` | `COST_GATE` | 不锈钢/合金钢小齿热后不精修极易产生高频啮合啸叫 |

## 四、装配选配与厂内检测能力边界

| 红线编号 | 控制项 | 本厂现状（请填实况） | 约束级别 | 对红军评审报告的约束影响 |
| --- | --- | --- | --- | --- |
| `RL-ASSY-01` | 垫片步进与分组选配能力 | 垫片最小步进：`___` mm；分组选配：`支持/不支持` | `COST_GATE` | 若不支持选配，不可提出依赖 0.005 mm 级严苛配合的改进方案 |
| `RL-ASSY-02` | 现有检测设备清单 | 齿轮测量中心 / 双啮仪 / 三坐标 / NVH 台架 | `ADVISORY` | 红军报告第四节“建议验证清单”必须优先使用本厂现有设备可测的指标 |

## 五、红军评审智能体强制校验规则（If-Then）

1. **双轴承过定位拦截（关联 `RL-CASE-01`）**
   - **IF** 竞品卡片建议在小齿后端增设滚珠轴承，且本厂对应加工方案的 `bearing_bore_coaxiality_mm > 0.015`；
   - **THEN** 强制触发 `RL-CASE-01` 警告过定位卡滞风险，优先推荐“低摩擦自润滑支撑衬套”或将“升级一夹多面精镗工装”归入 L2/L3。
2. **微观修形工艺落地校验（关联 `RL-GEAR-04`）**
   - **IF** 建议引入齿向不对称鼓形修形，但 `micro_modification_capability.lead_crowning_asymmetric == false`；
   - **THEN** 禁止归入 L1 速赢项，必须归入 L3 并标明需外协或新工艺投入。
3. **氧化膜吃紧侧隙预警（关联 `RL-PROC-03`）**
   - **IF** 主齿采用铝合金硬质阳极氧化，且输入方案未说明齿厚预减薄量；
   - **THEN** 强制提醒按 `anodizing_backlash_reduction_um` 核算最小法向侧隙，防止样机装配发紧。
4. **验证手段可执行性约束（关联 `RL-ASSY-02`）**
   - **IF** 本厂无齿轮测量中心或 NVH 台架；
   - **THEN** 红军报告第四节不得空泛要求“测齿向误差曲线”，而应转化为“涂红丹粉查不同泄力下的接触斑点偏移 + 三坐标复测轴承孔中心距”。

## 六、工程师驳回理由动态回写日志（第 4 周起持续追加）

```yaml
rejection_log:
  - date: "YYYY-MM-DD"
    project: "<项目代号/机型>"
    rejected_suggestion: "<被驳回的红军建议简述>"
    rejection_reason: "<工程师给出的本厂真实工艺/成本/模具原因>"
    promoted_to_redline: null   # 工艺主管确认后填入新编号，如 RL-CASE-06
```
