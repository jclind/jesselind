// Local stand-in for the FileSystem type in @davidsouther/jiffies@2.2.5 (MIT), lib/esm/fs.d.ts.
// Only the one member the simulator calls is declared.
export interface FileSystem {
    readFile(path: string): Promise<string>;
}
