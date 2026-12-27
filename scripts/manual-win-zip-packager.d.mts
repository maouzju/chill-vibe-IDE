export const WINDOWS_ZIP_ROOT_FOLDER_NAME: string

export function resolveZipEntryName(
  sourceDir: string,
  filePath: string,
  rootEntryName?: string,
): string

export function writeZipFromDirectory(
  sourceDir: string,
  zipPath: string,
  rootEntryName?: string,
): void

export function stageManualWindowsApp(input: {
  projectRoot: string
  outputDirAbsolute: string
  runtimeNodeModulesDir?: string
}): Promise<void>
