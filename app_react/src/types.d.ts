// 渲染层对 preload 暴露的 window.artistApp 的类型声明。
// 具体方法签名按阶段 5 需要列出，其余走索引签名，避免逐条维护 58 个声明。
export {};

type Api = (...args: any[]) => Promise<any>;

declare global {
  interface Window {
    artistApp: Record<string, Api> & {
      snapshot: () => Promise<any>;
      genOptions: () => Promise<any>;
      genSettings: () => Promise<any>;
      genSave: (payload: any) => Promise<any>;
      genTest: () => Promise<any>;
      genRun: (payload: any) => Promise<any>;
      genCancel: () => Promise<any>;
      genPause: (paused: boolean) => Promise<any>;
      genHistory: () => Promise<any>;
      genDelete: (id: any) => Promise<any>;
      genOpenFolder: () => Promise<any>;
      copy: (text: any) => Promise<any>;
      root: () => Promise<string>;
    };
  }
}
