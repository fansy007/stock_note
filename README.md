# 笺 · Stock Note

本机投资笔记。全屏阅读与编辑、自动保存与草稿恢复、图片、文件夹、标签和中文搜索、成交附录、双向引用、置顶及回收站。后续分析写成新笔记并引用原笔记，不保存内容历史版本。

## 启动

```bash
cd /Users/hg26502/claude/stock_note
./start.sh
```

打开 http://127.0.0.1:8878 。默认使用 `/Users/hg26502/anaconda3/bin/python`；启动脚本会安装缺失的 Python 依赖。MongoDB 必须已在本机运行。

可配置 `PORT`、`MONGO_URI`、`MONGO_DB`、`STOCK_NOTE_UPLOADS`、`STOCK_NOTE_PYTHON` 和 `STOCK_NOTE_MAX_FILE_BYTES`。本机默认使用 `vocab` 的 `stock_notes`、`stock_note_assets`、`stock_note_folders` 和 `stock_note_file_folders`。端口仅绑定本机地址。

## 使用

- 按 N 新建，按 / 搜索。编辑时 Cmd/Ctrl+S 立即保存。
- 正文支持格式工具，也能切换 Markdown；图片可以上传、粘贴或拖入。
- 切换页面时会等待保存。自动保存失败保留本地草稿；并发冲突可读取最新内容，或将草稿另存为新笔记。
- 日期是笔记对应的日期，可补记；创建/修改时间自动维护。每天可以有多篇笔记。
- 左侧文件夹支持新建、重命名和删除；每篇笔记归属一个文件夹，旧笔记自动显示在“未归档”。在文件夹内新建会自动归入当前文件夹，回看沿用原笔记文件夹。
- 列表点“选择”，勾选多篇后“移动到…”；可全选当前页，也能在目标选择器内新建文件夹。筛选、翻页、刷新会清空勾选；有并发修改的笔记跳过并提示，不覆盖。阅读/编辑页也有单篇移动入口。
- 文件夹、标签、关键词、日期、置顶/含成交/回收站视图取交集；切换文件夹保留标签，标签数量按当前文件夹和视图统计。顶部条件可逐个清除；文件夹数量不受标签、关键词和日期筛选影响。
- 删除文件夹只将其中的笔记（含回收站）移回未归档，保留正文、标签、成交与引用；笔记本身不删除。
- 标签用逗号分隔。成交附录仅在添加时填写，未知价格和数量留空。
- “写一篇回看”创建新笔记并引用当前笔记；旧笔记自动显示后续引用。
- 删除进入回收站，可以恢复；永久删除需再次确认。引用永久删除的笔记会显示“已删除的笔记”。
- 正文图片保存在上传目录。正文图片移除及笔记永久删除后保留图片文件，供其他笔记引用。

## 文件目录

云端 Stock Note 入口为 [HTTPS 根目录](https://106.15.193.117/)，Monoplay 入口为 [游戏目录](http://106.15.193.117/monoplay/)。云端使用独立数据库 `stock_note`，原件保存在 `/var/lib/stock-note/uploads`。Nginx 验证笔记登录后代理至 `127.0.0.1:8878`，由 `stock-note.service` 运行应用。`STOCK_NOTE_ALLOWED_HOSTS` 用于指定允许访问的云端主机名或 IP。`stock-note-cert-renew.timer` 负责 HTTPS 证书续期。

- 桌面侧栏并列显示笔记文件夹和文件目录。点文件目录旁的「＋」新建目录，点目录名在右侧列出文件并上传。点文本文件名或「查看」在右侧阅读，「返回目录」回到文件列表。手机顶部可切换文件目录。上传按顺序接收，失败的文件可以重试，同名文件分别保留。
- 单文件默认上限 10 GiB，可通过 `STOCK_NOTE_MAX_FILE_BYTES` 按字节调整。同一实例一次接收一个文件，重试会重传该文件。文本支持 UTF‑8，常见文本扩展名也支持 GB18030，在线预览显示开头最多 2 MiB。文件均可下载原件。
- 删除文件需要确认。只有空目录可以删除。文件原件在 `STOCK_NOTE_UPLOADS/files`，目录和文件索引在 `stock_note_file_folders`。备份时暂停写入，同时保存四个 MongoDB 集合和整个上传目录。

## 文件

- `DESIGN.md`：用户确认需求与设计。
- `store.py`：CLI 与 API 共用的数据校验/操作。
- `app.py`：Flask API；`assets.py`：图片验证与存储。
- `file_store.py`：文件目录索引、原件存储和文本预览。
- `cli.py`：JSON 命令行，`--help` 查看。技能安装在 `~/.codex/skills/stock-note`。
- `static/`：界面与本地固定版本的依赖。运行不需要 npm、构建、CDN 或外部字体。
- `tests/`：使用临时数据库的集成测试；不会写入 vocab。

## 验证与依赖

```bash
/Users/hg26502/anaconda3/bin/python -m pytest -q tests
node --check static/app.js
# 浏览器检查：本机 Chrome + npm ci 后，自动创建并清理隔离数据库
/Users/hg26502/anaconda3/bin/python tests/run_browser.py
```

package-lock.json 固定浏览器依赖源版本；static/vendor 内包含相应许可。只有更新浏览器依赖时才需要 npm install 和重新复制 vendor 文件。

默认个人本机单用户，无远程访问或账户系统。全文搜索按中文文字包含匹配并分页。

旧 stock-daily 技能已退役，原文备份位于 archive/stock-daily-codex 与 archive/stock-daily-claude。历史 Obsidian 报告未修改。

## 文件夹 CLI

```bash
/Users/hg26502/anaconda3/bin/python cli.py folders
/Users/hg26502/anaconda3/bin/python cli.py folder-add "2026 Q4 复盘"
/Users/hg26502/anaconda3/bin/python cli.py folder-rename <folder-id> "季度复盘" --revision <revision>
/Users/hg26502/anaconda3/bin/python cli.py list --folder <folder-id> --tag 黄金
/Users/hg26502/anaconda3/bin/python cli.py list --folder unfiled
/Users/hg26502/anaconda3/bin/python cli.py move --file /tmp/move.json
/Users/hg26502/anaconda3/bin/python cli.py folder-delete <folder-id> --revision <revision>
```

move.json 示例：`{"items":[{"id":"笔记ID","revision":1}],"folder_id":"文件夹ID"}`；移回未归档使用 `"folder_id":null`。每次最多 100 篇，逐篇按 revision 检查，结果区分 moved、unchanged 和 conflicts；遇到冲突先重新读取，不自动强制重试。新建/修改笔记也可传 folder_id。
