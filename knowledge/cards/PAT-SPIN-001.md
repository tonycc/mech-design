---
card_id: "PAT-SPIN-001"
source_type: "competitor_patent"      # competitor_patent | nvh_paper | schematic | standard
brand_or_author: "Shimano Inc. (Kei Saito)"
ref_number: "US10278377B2"
priority_ref: "JP2016-099944A (CN同族: CN201710261438.9A)"
source_url: "https://patents.google.com/patent/US10278377B2/en"
reel_type: ["spinning"]
gear_type: ["face_gear", "pinion"]
pain_points: ["assembly_tolerance_stackup", "meshing_clearance_consistency", "lid_alignment_sensitivity"]
process_required: ["cnc_precision", "die_casting_housing"]
legal_status: "Active (US, exp. ~2037; CN family expired)"
---

# 纺车轮主齿轴向定位基准统一至主机身（免拆侧盖调隙结构）

## 1. 解决的核心物理痛点
传统纺车轮将主齿轴向调隙垫片（adjuster washer）安装在**主齿背面与侧盖（lid member）第二轴承之间**。这带来两个直接工程问题：
*   **公差链跨零件耦合**：侧盖与主机身的二次装配偏差会直接叠加进主副齿啮合间隙，导致产线同一批次手感离散（部分发涩、部分松旷）。
*   **装配调试效率低**：每次试转发现齿感或间隙不对，都必须拆掉侧盖增减垫片再重装，而重装侧盖本身又会引入新的装配偏差。

## 2. 核心结构 / 参数解决机制
*   **基准统一到主机身（Chassis）**：小齿（pinion gear 12）由主机身内前后双轴承（14a、14b）支撑；专利将主齿轴（drive shaft 10）的轴向定位结构（positioning structure 40）同步移至**主机身侧的第一轴承（26）外端**，使主齿与小齿共享同一个主机身加工基准，彻底脱钩侧盖定位误差。
*   **外部定位件 + 垫片拉紧**：在主齿轴摇臂端内孔加工内螺纹（10c），旋入带径向凸缘（brim part 41b）的定位件（41），通过垫片（42）顶住第一轴承内圈（26b），再由轴承外圈（26a）顶靠主机身轴承座内壁（25c）实现轴向硬定位。
*   **侧盖侧主动留出间隙 D**：主齿本体（11a）与侧盖侧第二轴承（28）之间明确留出轴向间隙 `D`，既消除侧盖装夹公差对啮合的干涉，又避免第二轴承端面与主齿发生摩擦阻力。
*   **免拆侧盖快速微调**：整机合盖后即可从摇臂侧外孔拆装定位件 41 增减垫片 42；若采用 C 型开口垫片，甚至只需拧松定位件即可插拔换片。

## 3. 副作用与工程代价
*   **零件与机加工成本上升**：主齿轴端部需额外加工内螺纹并新增 1 个精密带凸缘螺纹定位件（41）。
*   **轴承座空间约束**：摇臂侧主机身轴承座（first boss 25）螺纹段内径必须大于第一轴承外径以便装拆操作，对机身局部壁厚、防水盖（19）及油封（18a）径向空间提出更紧凑的布局要求。

## 4. 对本厂设计的启发与触发规则（If-Then）
*   **IF** 纺车轮评审方案采用多螺丝分体压铸侧盖，且主齿轴向调隙垫片布置在“主齿与侧盖轴承之间”，同时目标定位中高端（对批量手感一致性敏感）；
*   **THEN** 预警侧盖装配公差耦合导致的批量啮合间隙漂移风险，建议评估“主齿轴向定位基准归口主机身第一轴承 + 侧盖侧预留间隙 D”架构，或将侧盖止口定位公差作为重点工艺控制项。
