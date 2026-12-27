// Wrangler bundles .html files as text, so a widget imports as a string.
declare module "*.html" {
  const html: string;
  export default html;
}
