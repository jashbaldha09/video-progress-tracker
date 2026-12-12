'use strict';

window.AppCharts = (() => {
  const { escapeHtml, formatDuration } = window.AppUtils;

  function renderCompletionDonut(completedSec, remainingSec, completedCount, totalCount) {
    const totalSec = completedSec + remainingSec;
    const pct = totalSec ? Math.round((completedSec / totalSec) * 100) : 0;
    const radius = 56;
    const circumference = 2 * Math.PI * radius;
    const completedArc = (pct / 100) * circumference;

    return `
      <div class="donut-wrap">
        <svg width="144" height="144" viewBox="0 0 144 144" role="img" aria-label="Overall completion ${pct}%">
          <circle cx="72" cy="72" r="${radius}" fill="none" stroke="var(--soft-grey)" stroke-width="14"></circle>
          <circle
            cx="72" cy="72" r="${radius}" fill="none"
            stroke="var(--red)" stroke-width="14" stroke-linecap="round"
            stroke-dasharray="${completedArc.toFixed(2)} ${circumference.toFixed(2)}"
            transform="rotate(-90 72 72)"
            style="transition: stroke-dasharray 0.55s cubic-bezier(0.22, 1, 0.36, 1);"
          ></circle>
          <text x="72" y="69" text-anchor="middle" fill="var(--ink)" font-size="24" font-weight="800" font-family="var(--font-display)">${pct}%</text>
          <text x="72" y="88" text-anchor="middle" fill="var(--muted)" font-size="11.5" font-weight="600">Completed</text>
        </svg>
        <div class="donut-legend">
          <div class="legend-row">
            <span class="legend-left"><span class="legend-swatch" style="background:var(--red)"></span>Completed</span>
            <strong>${completedCount} (${formatDuration(completedSec)})</strong>
          </div>
          <div class="legend-row">
            <span class="legend-left"><span class="legend-swatch" style="background:var(--soft-grey); border:1px solid var(--line-strong)"></span>Remaining</span>
            <strong>${Math.max(0, totalCount - completedCount)} (${formatDuration(remainingSec)})</strong>
          </div>
          <div class="legend-row" style="padding-top:8px;border-top:1px solid var(--line);">
            <span class="legend-left" style="color:var(--muted)">Total Tracked</span>
            <strong>${totalCount} items</strong>
          </div>
        </div>
      </div>
    `;
  }

  function renderProjectProgressBars(projects) {
    if (!projects.length) {
      return '<div class="empty-state">Create a project to see project-wise progress analytics.</div>';
    }
    return `
      <div class="bar-list">
        ${projects.map(project => {
          const totalSec = project.tasks.reduce((sum, t) => sum + t.sec, 0);
          const doneSec = project.tasks.filter(t => t.done).reduce((sum, t) => sum + t.sec, 0);
          const doneCount = project.tasks.filter(t => t.done).length;
          const pct = totalSec ? Math.round((doneSec / totalSec) * 100) : 0;
          return `
            <div class="bar-row">
              <div class="bar-row-head">
                <strong>${escapeHtml(project.name)}</strong>
                <span class="panel-note">${doneCount}/${project.tasks.length} · ${pct}%</span>
              </div>
              <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
            </div>
          `;
        }).join('')}
      </div>
    `;
  }

  return { renderCompletionDonut, renderProjectProgressBars };
})();
