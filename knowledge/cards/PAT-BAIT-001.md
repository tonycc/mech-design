---
card_id: "PAT-BAIT-001"
source_type: "competitor_patent"      # competitor_patent | nvh_paper | schematic | standard
brand_or_author: "Shimano Inc. (Tetsuo Inoue)"
ref_number: "US9723825B2 (Pub: US20150164056A1)"
priority_ref: "JP2013-259045A"
source_url: "https://patents.google.com/patent/US20150164056A1/en"
reel_type: ["baitcasting", "spinning"]
gear_type: ["helical", "spur", "face_gear", "pinion"]
pain_points: ["gear_feel_nvh", "monotonous_meshing_vibration", "light_load_smoothness"]
process_required: ["cold_forging", "precision_molding_or_5axis_cnc"]
legal_status: "Active (US/JP/EP/KR, US exp. ~2036 — 商用需做 FTO 规避)"
---

# 主齿工作面“非规则微幅参数调制”消除单调周期性齿感

## 1. 解决的核心物理痛点
行业常规降噪方案（如微模数齿轮 `JP2012-120444A`）通过缩小模数、增加齿数来缩短啮合振动周期。但即便模数做小、全齿加工精度拉满，**所有轮齿几何完全一致仍会产生单一频率、等周期的“单调周期性振动（monotonous vibrations）”**。这种规律的周期激励经摇臂传导至手指后，在空载或轻载慢摇时依然会被钓手敏锐感知为机械“齿感”。

## 2. 核心结构 / 参数解决机制
*   **反直觉的“波形调制部（Waveform Regulating Part）”**：在主齿收线受载工作面（first tooth surface）上，**有意使至少一个或部分轮齿的几何参数与其余轮齿存在受控差异**，主动打破等周期啮合激励。
*   **五类可调制几何特征（单选或组合）**：
    1. 压力角（Pressure Angle, PA）
    2. 齿距（Pitch, PE）
    3. 螺旋角（Torsion / Helix Angle, TA）
    4. 齿廓形状（Tooth Profile Shape, TS）
    5. 齿向形状（Tooth Trace Shape, TLS）
*   **体感转化机理**：通过让不同轮齿啮合时的振动周期与幅值产生非规则组合，打散单一阶次的啮合频率峰值，将“规律机械敲击感”转化为类似手指划过丝绸或天鹅绒的细腻复合微振（texture vibrations）。
*   **实施位置与参考规格**：
    *   **优先做在主齿而非小齿**：小齿齿数少、波形调制自由度低，专利建议优先在齿数更多的主齿工作面上设置。
    *   **文中参考几何**：水滴轮实施例采用斜齿圆柱主齿（`z ≈ 42`, 螺旋角 `≤ 20°`）；纺车轮实施例采用面齿轮主齿（`z = 31`, 外径 `25.9 mm`, 内径 `21.4 mm`, 偏置距 `6.5 mm`）配斜齿小齿（`m = 0.65 mm`, 压力角 `20°`, `z = 6`, 变位系数 `+0.5`, 螺旋角 `55°`）。

## 3. 副作用与工程代价
*   **传统滚齿无法直接实现**：常规连续分度滚齿天然产出等齿距、等齿形齿轮；要实现单个或部分轮齿的差异化微调，高度依赖**冷锻精密模腔一次成型**或高成本的**逐齿精磨 / 五轴成形加工**。
*   **参数边界极度敏感**：差异量过小无法打散单频峰，差异量过大则会直接退化为“单齿周期磕碰异响”并造成局部齿面接触应力飙升，必须依赖精密 NVH 台架反复标定。
*   **专利侵权风险（FTO）**：该专利在美、日、欧、韩均处于有效期内，直接照搬商用存在侵权风险。

## 4. 对本厂设计的启发与触发规则（If-Then）
*   **IF** 水滴轮或纺车轮方案已采用小模数斜齿（高重合度）且加工精度达标，但空载/轻载慢摇时仍存在均匀、规律的单频“机械齿感”；
*   **THEN** 提示研发团队跳出“无止境追求 100% 等齿一致性”的惯性思路，将“主齿微幅非周期修形/频谱打散”列入下一代平台级 NVH 预研方向（L3），并提醒在 CAE 传递误差仿真中验证阶次能量分散效果及做好专利规避评估。
