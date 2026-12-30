export declare const ZIG_VERSION: string;
export declare const EXAMPLES: string;
export declare const PREBUILT: string;
export declare function findZig(): { command: string; args: string[]; version: string };
export declare function sources(): string[];
export declare function devicesIn(folder: string): string[];
export declare function buildDevice(folder: string, out: string, options?: { host?: boolean }): Promise<{ name: string; wasm: string; program?: string }>;
