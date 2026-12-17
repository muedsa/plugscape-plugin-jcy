export interface RuntimeState {
  hosts: string[] | null;
  hostIndex: number;
  masterSecret: string;
  signSecret: string;
  deviceSecret: string;
  secretsLoaded: boolean;
}

/** 进程内会话状态；init 会调用 resetRuntimeState，重新读取设置与 storage 缓存。 */
export const runtime: RuntimeState = {
  hosts: null,
  hostIndex: 0,
  masterSecret: "",
  signSecret: "",
  deviceSecret: "",
  secretsLoaded: false,
};

export function resetRuntimeState(): void {
  runtime.hosts = null;
  runtime.hostIndex = 0;
  runtime.masterSecret = "";
  runtime.signSecret = "";
  runtime.deviceSecret = "";
  runtime.secretsLoaded = false;
}
