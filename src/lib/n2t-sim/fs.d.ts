import { FileSystem } from "./vendor/jiffies/fs.js";
export declare function load(fs: FileSystem, path: string): Promise<number[]>;
export declare function loadAsm(fs: FileSystem, path: string): Promise<number[]>;
export declare function loadHack(fs: FileSystem, path: string): Promise<number[]>;
