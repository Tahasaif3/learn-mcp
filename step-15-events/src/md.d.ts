// Wrangler bundles .md files as text (see "rules" in wrangler.jsonc), so a skill file imports as a string.
declare module "*.md" {
  const text: string;
  export default text;
}
