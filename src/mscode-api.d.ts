declare module '@mscode/api' {
  const mscode: Record<string, any>;
  export const commands: Record<string, any>;
  export const languages: Record<string, any>;
  export const processes: Record<string, any>;
  export const system: Record<string, any>;
  export const tasks: Record<string, any>;
  export const window: Record<string, any>;
  export const workspace: Record<string, any>;
  export default mscode;
}
