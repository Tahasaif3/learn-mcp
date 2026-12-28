// Vite can import a text file as a string with "?raw". The Workers test runtime has no file system,
// so this is how the tests read the policy documents in policies/.
declare module "*.txt?raw" {
  const content: string;
  export default content;
}
