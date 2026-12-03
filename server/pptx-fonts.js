import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** @typedef {{family:string,baseline:number,height:number,aliases:string[],face:string,weight:number,italic:boolean}} InstalledFace */

const run = promisify(execFile);
// WPF reports both the typographic families and the legacy names exposed in Office.
const inventory = String.raw`
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName PresentationCore
$faces = foreach ($family in [Windows.Media.Fonts]::SystemFontFamilies) {
  foreach ($typeface in $family.GetTypefaces()) {
    $glyph = $null
    if ($typeface.TryGetGlyphTypeface([ref]$glyph)) {
      [pscustomobject]@{
        family = $family.Source
        baseline = $glyph.Baseline
        height = $glyph.Height
        aliases = @($glyph.Win32FamilyNames.Values)
        face = ($glyph.Win32FaceNames.Values | Select-Object -First 1)
        weight = $typeface.Weight.ToOpenTypeWeight()
        italic = $typeface.Style -ne [Windows.FontStyles]::Normal
      }
    }
  }
}
ConvertTo-Json -InputObject @($faces) -Compress -Depth 3
`;

/** @type {Promise<InstalledFace[]>|undefined} */
let installed;
export function installedFaces() {
  if (process.platform !== 'win32') return Promise.resolve(/** @type {InstalledFace[]} */ ([]));
  installed ??= run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(inventory, 'utf16le').toString('base64')], { windowsHide:true, maxBuffer:8_000_000 })
    .then(({ stdout }) => /** @type {InstalledFace[]} */ (JSON.parse(stdout))).catch(error => {
      installed = undefined;
      throw error;
    });
  return installed;
}

/** @param {InstalledFace[]} faces @param {string} name */
export function matchingFaces(faces, name) {
  const key = name.toLowerCase();
  return faces.filter(face => [face.family, ...face.aliases].some(alias => alias.toLowerCase() === key));
}
