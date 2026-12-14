import { renderAsync } from "pele/lazy";

export async function diagram(code: string) {
  const { svg } = await renderAsync(code, {
    fontFamily: '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif',
    links: false, images: false,
  });
  // Keep generated SVG outside the document. Supply the palette inside the
  // image because CSS variables cannot cross the image boundary.
  const url = (palette: string) => "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(svg.replace('style="', `style="${palette};`));
  return {
    light: url(""),
    dark: url("--pele-bg:#0a0a0a;--pele-fg:#fafafa;--pele-line:#a3a3a3;--pele-muted:#a3a3a3;--pele-surface:#262626;--pele-surface-alt:#333;--pele-border:#525252"),
  };
}
