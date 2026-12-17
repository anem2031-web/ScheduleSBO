# Run from the project root. Review the dry run before supplying its digest to -ApplyPlan.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [string[]]$ConfirmedMap = @(), # PIN:employeeId, only for manually confirmed cards
    [string]$ApplyPlan
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.Drawing

function ConvertTo-PrivateThumbnail([IO.Compression.ZipArchiveEntry]$Entry) {
    if ($Entry.Length -lt 4 -or $Entry.Length -gt 2MB) { throw 'Unexpected JPEG size' }
    $inputStream = $Entry.Open()
    $content = [IO.MemoryStream]::new()
    $thumb = [IO.MemoryStream]::new()
    $hash = [Security.Cryptography.SHA256]::Create()
    $image = $bitmap = $graphics = $null
    try {
        $inputStream.CopyTo($content)
        if ($content.Length -ne $Entry.Length) { throw 'Invalid JPEG length' }
        $content.Position = 0
        $digest = [BitConverter]::ToString($hash.ComputeHash($content)).Replace('-','').ToLowerInvariant()
        $content.Position = 0
        $image = [Drawing.Image]::FromStream($content, $false, $true)
        if ($image.RawFormat.Guid -ne [Drawing.Imaging.ImageFormat]::Jpeg.Guid -or
            $image.Width -ne $image.Height -or $image.Width -gt 2048) { throw 'Expected square JPEG' }
        # Re-encode from pixels without retaining metadata or writing files.
        $bitmap = [Drawing.Bitmap]::new(160, 160)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.DrawImage($image, 0, 0, 160, 160)
        $bitmap.Save($thumb, [Drawing.Imaging.ImageFormat]::Jpeg)
        return @{ sha = $digest; jpeg = [Convert]::ToBase64String($thumb.ToArray()) }
    } finally {
        foreach ($item in @($graphics,$bitmap,$image,$hash,$thumb,$content,$inputStream)) {
            if ($null -ne $item) { $item.Dispose() }
        }
    }
}

$archiveFile = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Archive).Path)
try {
    $csv = @($archiveFile.Entries | Where-Object { $_.Name -like '*.csv' })
    $pictures = @($archiveFile.Entries | Where-Object { $_.Name -like '*.jpg' })
    if ($csv.Count -ne 1 -or $csv[0].Length -gt 1MB -or $pictures.Count -gt 500) { throw 'Invalid archive' }
    $reader = [IO.StreamReader]::new($csv[0].Open(),[Text.Encoding]::UTF8)
    try { $rows = @($reader.ReadToEnd().Replace("`r","") | ConvertFrom-Csv) }
    finally { $reader.Dispose() }
    if ($rows.Count -lt 1 -or $rows.Count -ne $pictures.Count) { throw 'Check photo manifest' }
    $prefix = $csv[0].FullName.Substring(0, $csv[0].FullName.Length - $csv[0].Name.Length)
    $photos = foreach ($row in $rows) {
        $pin = $row.'رقم البصمة'
        $name = $row.'اسم العامل'.Trim() -replace '\s+', ' '
        $path = 'الصور/' + $pin + ' - ' + $name + '.jpg'
        if ($pin -notmatch '^[0-9]{1,20}$' -or $row.'حالة الصورة' -cne 'متوفرة' -or
            $row.'ملف الصورة' -cne $path) { throw 'Invalid manifest entry' }
        $file = @($pictures | Where-Object { $_.FullName -ceq ($prefix + $path) })
        if ($file.Count -ne 1) { throw 'Missing or duplicate JPEG' }
        $photo = ConvertTo-PrivateThumbnail $file[0]
        $photo.pin = $pin
        $photo.name = $name
        $photo
    }
} finally { $archiveFile.Dispose() }

$OutputEncoding = [Text.UTF8Encoding]::new($false)
$payload = @{ photos = @($photos); confirmed = @($ConfirmedMap); apply = $ApplyPlan }
$payload | ConvertTo-Json -Depth 4 -Compress | & node --import tsx scripts/import-worker-photos.ts
if ($LASTEXITCODE -ne 0) { throw 'Photo import did not complete' }
