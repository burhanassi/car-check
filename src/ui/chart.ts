// رسم بياني خطي بسيط على <canvas> بدون أي مكتبة.

export interface Series {
  label: string;
  color: string;
  points: Array<{ x: number; y: number }>; // x = وقت، y = قيمة
}

/** يرسم سلسلة أو أكثر على canvas مع محاور وشبكة خفيفة. */
export function drawLineChart(canvas: HTMLCanvasElement, series: Series[]): void {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 320;
  const cssH = canvas.clientHeight || 180;
  canvas.width = Math.floor(cssW * dpr);
  canvas.height = Math.floor(cssH * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const pad = { top: 10, right: 10, bottom: 20, left: 40 };
  const w = cssW - pad.left - pad.right;
  const h = cssH - pad.top - pad.bottom;

  const all = series.flatMap((s) => s.points);
  if (all.length === 0) {
    ctx.fillStyle = '#888';
    ctx.font = '14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('لا توجد بيانات', cssW / 2, cssH / 2);
    return;
  }

  const xs = all.map((p) => p.x);
  const ys = all.map((p) => p.y);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);
  let yMin = Math.min(...ys);
  let yMax = Math.max(...ys);
  if (yMin === yMax) {
    yMin -= 1;
    yMax += 1;
  }
  const xr = xMax - xMin || 1;
  const yr = yMax - yMin || 1;

  const px = (x: number) => pad.left + ((x - xMin) / xr) * w;
  const py = (y: number) => pad.top + h - ((y - yMin) / yr) * h;

  // شبكة + تسميات محور Y
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.fillStyle = '#9aa';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'right';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (h * i) / 4;
    const val = yMax - (yr * i) / 4;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + w, y);
    ctx.stroke();
    ctx.fillText(val.toFixed(0), pad.left - 4, y + 4);
  }

  // الخطوط
  for (const s of series) {
    if (s.points.length === 0) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    s.points.forEach((p, i) => {
      const X = px(p.x);
      const Y = py(p.y);
      if (i === 0) ctx.moveTo(X, Y);
      else ctx.lineTo(X, Y);
    });
    ctx.stroke();
  }
}
