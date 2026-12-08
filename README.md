# 云谷任务 · 换肤（YunguClassRoom Skin Plugin）

一个 Chrome 扩展，只在**你自己的浏览器本地**给「云谷课堂」重新排版和配色：毛玻璃 + 连续曲率圆角的 Notion 风界面、任务倒计时与紧急度、课程筛选、跟随系统的深色模式、已交任务排序、学校校历重排与导出，外加一个统一的设置页。不上传任何数据，不额外发请求。

> A Chrome extension that reskins 云谷课堂 (YunguClassRoom) — Notion-style cards, countdowns, system-following dark mode, task sorting, and a unified settings page. Everything runs locally; nothing is uploaded.

**当前版本：v2.1.2** ｜ 作用范围：`task.yungu.org` · `evaluation.yungu.org` · `further-education.yungu.org`

---

## 功能

### 外观
- **毛玻璃 + 连续曲率圆角**：顶栏、侧栏、卡片、校历表头都是毛玻璃；所有圆角都用超椭圆（squircle）遮罩画出来，不用普通 `border-radius`，曲率连续、放大看也不折角
- **任务列表重排**：卡片只留「课程名 / 倒计时 + 截止时间 / 状态」，预计用时和布置日期不再占地方；平台自带的筛选控件隐藏，换成插件自己的一套
- **课程筛选**：顶栏下拉按课程过滤当前页（已交 / 已归档页签跨页筛选）
- **倒计时与紧急度标记**：临近截止的任务会被标出来，逾期的会呼吸
- **学校校历重排**：去掉斑马底色改成 1px 列线，今天一列高亮、周末两列压淡，事件块错峰入场；深色下保留学校水印；行与行之间那些横向虚线也去掉了
- **课表只留日历视图**：平台另外三个视图按钮和它自带的导出都隐藏，换成插件自己的「导出」按钮
- **课表导出重做**：导出 Excel 是真正的 `.xlsx`，含「课表」网格和「明细」列表两个工作表，跨时段自动合并单元格；导出图片用 canvas 自绘整周，滚出屏幕的部分也截得全，水印改用文字平铺
- **任务页更干净**：任务日历、顶部二级导航栏、盖在任务列表上的那块空白、列表视图切换按钮、首页深色开关都去掉了
- **问题反馈两个入口**：点「问题反馈」先选「云谷课堂问题反馈」（正常打开平台反馈页）或「美化插件问题反馈」（自动唤起本机邮件 App，默认发给作者）
- **深色模式兜底**：页面里漏改的深色文字 / 图标会被自动巡检出来统一提亮；骨架屏和加载态在深色下统一成同一个色调
- **深色模式**：可跟随系统（系统切换外观时自动跟着变），也可手动锁定浅色 / 深色
- **任务统计页默认不显示**：菜单入口隐藏、直接访问会跳回任务列表；设置里可以重新打开
- **启动动画**：打开云谷课堂时播放学校 logo 动画，可设「每次打开 / 每天一次 / 每次会话」，点一下或按 `Esc` 跳过
- **已交任务排序**：任务列表「已交 / 已归档」页签可按提交时间 / 截止时间 / 发布时间排序，方向可选「最新在前 / 最早在前」

### 账号
设置页里可以直接：**改头像**、**重置密码**、**切换界面语言**（中 / 英，已打开的页面会自动刷新）、**退出登录**。

### 站内信未读红点
修好了新版站内信页面「已读之后左下角红点不消失」的问题——徽标会跟真实未读数对齐。

---

## 安装

### 方式一：加载已解压的扩展程序（开发者 / 体验最好）
1. 克隆或下载本仓库
2. 打开 Chrome，地址栏输入 `chrome://extensions/`
3. 右上角打开「开发者模式」
4. 点「加载已解压的扩展程序」，**选择本仓库根目录**（就是有 `manifest.json` 的那一层）
5. 打开云谷课堂即可看到效果

### 方式二：下载发行包
从 [Releases](https://github.com/dengruihan/YunguClassRoom-skin-plugin/releases) 下载 `yungu-task-skin-vX.Y.Z.zip`，解压后同样用「加载已解压的扩展程序」选择解压出来的文件夹。

> 更新插件后如果没看到效果，去 `chrome://extensions/` 点一下插件卡片上的刷新按钮。

---

## 使用

- 点浏览器工具栏的插件图标 → 快捷开关（启用 / 深色模式 / 打开设置页）
- 完整设置在插件的「设置」页面：外观、排序、启动动画、账号、关于
- 任务排序也能直接在「我的任务」页面顶部的工具条里切换

---

## 隐私

- 所有样式与逻辑都在本机完成，**不上传任何数据**
- 权限只有 `storage`（存你的偏好设置），加上对云谷课堂几个域名的访问权限（用于改样式、读你自己的任务数据）
- 账号相关操作直接调用云谷课堂自己的页面和接口

---

## 目录结构

```
manifest.json        扩展清单（MV3）
background.js        后台服务工作线程
content.js           内容脚本：主题、布局、排序、设置应用
content.css          页面样式
content-app.css      应用级样式补丁
bridge.js            MAIN world 桥：转发页面接口响应
splash.js / splash.css  启动动画
options.html/js/css  设置页
popup.html/js        工具栏弹窗
icons/               扩展图标
release/             可直接下载的发行包
```

## 开发

```bash
git clone https://github.com/dengruihan/YunguClassRoom-skin-plugin.git
cd YunguClassRoom-skin-plugin
# 改完代码后，到 chrome://extensions/ 点插件的刷新按钮即可生效
```

- `content.js` 在 `document_start` 注入，跨域 iframe 里也生效
- `bridge.js` 以 `world: "MAIN"` 注入，负责在页面主世界里把 `listLearningOverview` 的响应原样转发出来
- 调试时可在网址后加 `?yts-splash=play` / `?yts-splash=off` 强制开 / 关启动动画

## License

[MIT](LICENSE)
