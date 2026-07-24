# 力力坐标工具

一个完全运行在浏览器中的坐标工具箱，保留原版三条工作流程：

- 手动录入 Decimal、DMS、DDM、CGCS2000、UTM 点位并生成 KMZ
- 导入 Excel、CSV、TXT 坐标表并生成 KMZ
- 将 KMZ / KML 点位转换为 CGCS2000 或 UTM 坐标 TXT

## 在线使用

<https://helidezhanghao.github.io/lili-coordinate-tool/>

## 隐私与运行方式

坐标与文件只在当前浏览器内处理，不会上传到应用服务器。网站通过 GitHub Pages
作为纯静态文件发布，没有常驻后端进程，因此不会出现因闲置导致的应用休眠或冷启动。

## 本地运行

```bash
npm install
npm run dev
```

生产构建与测试：

```bash
npm test
```

推送到 `main` 后，GitHub Actions 会自动构建并发布 GitHub Pages。
