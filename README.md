<h1 align="center">雨课堂考试助手</h1>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/%E9%9B%A8%E8%AF%BE%E5%A0%82%E8%80%83%E8%AF%95%E5%8A%A9%E6%89%8B/opldlldmnaccpklolglicclmikcheidd?pli=1">
    <img src="https://img.shields.io/chrome-web-store/v/opldlldmnaccpklolglicclmikcheidd?style=flat-square&color=007acc&label=chrome%20web%20store" alt="Chrome Web Store">
  </a>
  <img src="https://img.shields.io/badge/manifest-v3-orange?style=flat-square" alt="Manifest V3">
  <img src="https://img.shields.io/badge/platform-Chrome%20%7C%20Edge-97ca00?style=flat-square" alt="Platform">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-GPLv3-blue?style=flat-square" alt="License">
  </a>
</p>

<p align="center">
  <strong>本项目是一款基于雨课堂的 Chrome 扩展程序</strong><br/>
  <strong>集成试题自动抓取、API 自动化解题及全量内容（文本/图片）导出功能</strong>
</p>

当前版本：`1.5.0`

## 界面预览

**考试模式预览（紧凑模式）：**

![题目模式截图](/preview3.png)

![题目模式截图](/preview1.png)

**试卷模式预览：**

![模式截图](/preview2.png)

## 核心功能

- **全场景支持**：
  - **题目提取**：不仅支持**测验/考试**页面，还能完美适配**查看试卷 (Result)** 页面，一键提取题目、选项、**正确答案及解析**。
  - **v2 测验页面适配**：针对 `/v2/web/studentQuiz/*` 页面，自动遍历外层页面及同源 iframe 内的题目和 PPT 内容，解决题目实际加载在 iframe 中时无法提取的问题。
  - **动态内容等待**：兼容 iframe 延迟加载、异步渲染和题目 DOM 动态变化，内容出现后自动重新检测。
  - **云作业适配**：支持新版 `/v2/web/cloud/student/exercise` 云作业页面，可从页面缓存或逐题加载中提取完整题目。
  - **加密字体还原**：自动识别雨课堂题目中的加密中文字体，本地生成并缓存字形映射，恢复题干、译文和填空说明中的中文内容。
  - **课件提取**：智能提取雨课堂课件中的每一页 PPT，支持拖拽排序、删除和一键拼接成长图；图片地址会根据所在文档解析，兼容 iframe 内的相对路径资源。

- **AI 智能解答**：
  - **一键分析**：支持单题或批量调用大语言模型（如 Gemini 3.0 Proview 等）进行解答。
  - **Prompt 工作流**：支持一键导出包含题目、选项、图片 base64 和返回 schema 的完整 Prompt，便于复制到任意模型中解题。
  - **结果导入与回填**：支持粘贴模型返回的 JSON 解题结果，自动展示答案，并回填到原雨课堂页面；云作业页面会逐题切换填入，不会自动提交。
  - **结构化题面导出与 Confirm-First 面板**：助手页（PPT 卡片视图、题目视图、复习试卷视图）右下角提供可折叠「确认回填」面板，支持导出结构化题面 JSON（自动标记含图、公式、疑似加密字体需看图/核对教材的题目），粘贴答案包预览高亮风险项、勾选「仅填未答」、先执行不写入的预览填充，并在用户显式确认后于后台 DOM 填入并保存填空（绝不自动交卷）。
  - **v2 测验后台 DOM 回填**：适配 `/v2/web/studentQuiz/*` -> `/v/quiz/quiz_result/*` -> `/v/index/blanks/answer/quiz/*` 嵌套 iframe 填空流程，基于原生 setter + 事件派发 + `MutationObserver`/load 事件等待，不抢占窗口焦点。
  - **格式兼容**：完美渲染 AI 返回的数学公式（KaTeX）、代码块（Prism.js）和 Markdown 格式。

- **性能与安全**：
  - **按页面加载资源**：普通雨课堂页面仅加载提取和回填所需脚本，KaTeX、Markdown-it、Prism.js 等渲染库按结果页面需要加载，减少页面初始化开销。
  - **AI 请求保护**：批量解题和图片转换默认限制并发任务数，避免短时间内创建过多请求；AI 请求最长等待 30 秒，图片转换最长等待 15 秒。
  - **跨窗口通信保护**：配置保存和解题结果导入仅接受同源且来自已打开结果窗口的消息，并校验消息类型、数据类型和字段长度。
  - **安全结果渲染**：答案、错误信息和普通文本使用安全文本节点渲染；Markdown 关闭原始 HTML，提取内容会清理脚本、iframe、对象和嵌入元素。

- **灵活的布局与导出**：
  - **多种视图**：提供“正常”、“紧凑”和“超紧凑”三种布局，满足不同场景下的阅读和截图需求。
  - **内容导出**：轻松将题目复制为纯文本，或将题目中的所有图片批量导出到本地。

## 快速开始

### 方式一：Chrome 商店安装（推荐）

直接访问 Chrome 应用商店进行安装，享受自动更新：

> **[📥 点击前往 Chrome Web Store 安装](https://chromewebstore.google.com/detail/%E9%9B%A8%E8%AF%BE%E5%A0%82%E8%80%83%E8%AF%95%E5%8A%A9%E6%89%8B/opldlldmnaccpklolglicclmikcheidd?pli=1)**

⚠️ **注意**：由于应用商店的审核周期原因，**商店内的插件版本通常会落后 GitHub 仓库一个小版本**。如果您需要体验最新的功能特性或紧急修复，请使用下方的“手动安装”方式。

---

### 方式二：手动安装（最新版）

如果你需要使用 Github 仓库中的最新代码，可以通过“开发者模式”手动安装：

1.  **下载代码**：点击本页面右上角的 `Code` -> `Download ZIP`，下载并解压。
2.  **打开扩展管理**：在 Chrome 或 Edge 浏览器地址栏输入 `chrome://extensions/` 并回车。
3.  **开启开发者模式**：在页面右上角，打开“开发者模式” (Developer mode) 开关。
4.  **加载扩展**：点击“加载已解压的扩展程序” (Load unpacked) 按钮，选择刚刚解压的文件夹，并且固定到工具栏中。
5.  **安装成功**：插件图标会出现在工具栏中，安装完成！

### 使用说明

1.  登录并进入雨课堂的任意测验、试卷或课件页面。
2.  点击浏览器工具栏右上角的 **“雨课堂试题提取工具”** 图标。
3.  插件会自动检测页面内容；对于 `/v2/web/studentQuiz/*` 页面，请等待同源 iframe 完成加载，随后会在新标签页中呈现提取和整理后的内容。
4.  如果页面使用了新的加密字体，首次提取会自动生成本地映射，可能需要等待数秒；同一字体后续会直接复用缓存。
5.  （可选）在打开的页面中，点击 **“API 配置”**，输入你的大语言模型 API 信息，即可启用 AI 解析。
6.  （可选）点击 **“导出Prompt”** 可复制完整解题 Prompt；将模型返回的 JSON 粘贴到 **“导入解题结果”** 后，插件会把答案回填到原雨课堂页面，但不会自动提交。

## 支持项目

如果你觉得这个项目对你有帮助，请给我一个免费的 ⭐ Star！你的支持是我持续更新和改进的最大动力。

## 许可证

本项目采用 [GPLv3 License](LICENSE.txt) 开源。

## 免责声明

本项目仅供个人学习和技术研究使用，请在遵守相关法律法规和平台用户协议的前提下使用。请勿用于任何商业或违规用途。
