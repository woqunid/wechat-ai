export function coverCrop(width, height, ratio, zoom = 1, horizontal = 0.5, vertical = 0.5) {
  const croppedWidth = Math.min(width, height * ratio) / Math.max(1, zoom);
  const croppedHeight = croppedWidth / ratio;
  return { x: (width - croppedWidth) * Math.max(0, Math.min(1, horizontal)), y: (height - croppedHeight) * Math.max(0, Math.min(1, vertical)), width: croppedWidth, height: croppedHeight };
}

export function drawCover(canvas, image, { ratio, zoom, horizontal, vertical, title, color }) {
  canvas.width = 1200;
  canvas.height = Math.round(1200 / ratio);
  const ctx = canvas.getContext('2d');
  const crop = coverCrop(image.naturalWidth, image.naturalHeight, ratio, zoom, horizontal, vertical);
  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
  if (title.trim()) {
    ctx.font = 'bold 64px sans-serif';
    const lines = [];
    let line = '';
    for (const char of title.trim()) {
      if (ctx.measureText(line + char).width > 1080 || char === '\n') { lines.push(line); line = ''; }
      if (char !== '\n') line += char;
    }
    if (line) lines.push(line);
    const start = canvas.height - 44 - lines.length * 84;
    ctx.fillStyle = 'rgba(0,0,0,0.58)'; ctx.fillRect(0, Math.max(0, start - 30), canvas.width, canvas.height - start + 30);
    ctx.fillStyle = color; ctx.textBaseline = 'top';
    lines.forEach((text, index) => ctx.fillText(text, 60, start + index * 84));
  }
}

export const coverBlob = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('封面生成失败，请重新选择图片')), 'image/png'));
