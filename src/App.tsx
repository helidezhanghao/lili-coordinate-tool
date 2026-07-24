import { CoordinateWorkbench } from "./coordinate-workbench";

export function App() {
  return (
    <main className="site-shell">
      <header className="site-header">
        <div className="header-inner">
          <a className="brand" href="#top" aria-label="返回力力坐标工具首页">
            <span className="brand-mark" aria-hidden="true">力</span>
            <span>力力坐标工具</span>
          </a>
          <div className="header-privacy">
            <span aria-hidden="true" />
            文件仅在当前浏览器处理
          </div>
        </div>
      </header>

      <div id="top" className="page-content">
        <section className="hero" aria-labelledby="page-title">
          <p className="eyebrow">Coordinate Toolkit</p>
          <h1 id="page-title">坐标处理，<br />简单一点。</h1>
          <p className="hero-copy">
            手动录入点位、导入坐标表格，或将 KMZ / KML 转成投影坐标。
            原版工具箱的三项核心功能，都在这里。
          </p>
          <a className="hero-link" href="#toolbox">
            开始使用
            <span aria-hidden="true">↓</span>
          </a>
        </section>

        <section className="capability-strip" aria-label="支持的原版功能">
          <article>
            <span>01</span>
            <div>
              <strong>手动点位</strong>
              <p>录入多种坐标格式并生成 KMZ</p>
            </div>
          </article>
          <article>
            <span>02</span>
            <div>
              <strong>文件导入</strong>
              <p>读取 Excel、CSV 与 TXT 坐标表</p>
            </div>
          </article>
          <article>
            <span>03</span>
            <div>
              <strong>KMZ 转坐标</strong>
              <p>输出 CGCS2000 或 UTM 文本</p>
            </div>
          </article>
        </section>

        <CoordinateWorkbench />
      </div>

      <footer className="site-footer">
        <span>力力坐标工具</span>
        <span>所有坐标与文件均在当前浏览器中处理</span>
      </footer>
    </main>
  );
}
