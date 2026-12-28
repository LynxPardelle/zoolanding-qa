#requires -Version 7.0
param(
    [ValidateSet('UI', 'Store', 'Read', 'Forget')]
    [string]$Action = 'UI',
    [string]$AliasName
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
$VerbosePreference = 'SilentlyContinue'
$DebugPreference = 'SilentlyContinue'

function Get-VaultPath([string]$Name) {
    if ($Name -cnotmatch '\A[a-z][a-z0-9-]{1,30}\z') { throw 'alias' }
    $path = [IO.Path]::Combine($script:vault, "access-$Name.dpapi")
    if ([IO.File]::Exists($path) -and ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'link'
    }
    return $path
}

function ConvertFrom-VaultRecord([byte[]]$Bytes) {
    $doc = [Text.Json.JsonDocument]::Parse([Text.UTF8Encoding]::new($false, $true).GetString($Bytes))
    try {
        $root = $doc.RootElement
        # GetProperty is case-sensitive. Requiring exactly four properties excludes duplicates.
        if (@($root.EnumerateObject()).Count -ne 4) { throw 'fields' }
        $record = [ordered]@{
            alias = $root.GetProperty('alias').GetString()
            role = $root.GetProperty('role').GetString()
            code = $root.GetProperty('code').GetString()
            expires = $root.GetProperty('expires').GetInt64()
        }
        if ($record.alias -cnotmatch '\A[a-z][a-z0-9-]{1,30}\z' -or
            $record.role -cnotin @('reporter', 'operator', 'administrator')) { throw 'record' }
        if ($record.role -ceq 'administrator') {
            if ($record.alias -cnotmatch '\Aqa-[a-z][a-z0-9-]{2,27}\z' -or
                $record.expires -ne 0 -or $record.code -cnotmatch '\A[!-~]{32,128}\z') { throw 'record' }
        } elseif ($record.code -cnotmatch '\A[0-9a-f]{44}\z' -or
            $record.expires -lt 1 -or $record.expires -gt 253402300799) { throw 'record' }
        return $record
    } finally { $doc.Dispose() }
}

function Get-VaultEntropy([string]$Name) {
    return ,([Text.Encoding]::UTF8.GetBytes("ZooLandingQA/testing/v1/$Name"))
}

function Save-VaultRecord {
    if (![Console]::IsInputRedirected) { throw 'stdin' }
    $buffer = [byte[]]::new(4097)
    try {
        $stdin = [Console]::OpenStandardInput()
        $size = 0
        while ($size -lt $buffer.Length) {
            $n = $stdin.Read($buffer, $size, $buffer.Length - $size)
            if ($n -eq 0) { break }
            $size += $n
        }
        if ($size -lt 1 -or $size -ge $buffer.Length) { throw 'size' }
        $plain = [byte[]]::new($size)
        try {
            [Array]::Copy($buffer, $plain, $size)
            $record = ConvertFrom-VaultRecord $plain
            $path = Get-VaultPath $record.alias
            $encrypted = [Security.Cryptography.ProtectedData]::Protect(
                $plain, (Get-VaultEntropy $record.alias), [Security.Cryptography.DataProtectionScope]::CurrentUser)
        } finally { [Array]::Clear($plain, 0, $plain.Length) }
    } finally { [Array]::Clear($buffer, 0, $buffer.Length) }
    # CreateNew is the reservation. No overwrite or plaintext temporary file.
    $file = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $file.Write($encrypted, 0, $encrypted.Length)
        $file.Flush($true)
    } finally { $file.Dispose() }
}

function Get-VaultRecord([string]$Name) {
    $path = Get-VaultPath $Name
    if ([IO.FileInfo]::new($path).Length -gt 8192) { throw 'size' }
    $plain = [Security.Cryptography.ProtectedData]::Unprotect(
        [IO.File]::ReadAllBytes($path), (Get-VaultEntropy $Name), [Security.Cryptography.DataProtectionScope]::CurrentUser)
    try {
        $item = ConvertFrom-VaultRecord $plain
        if ($item.alias -cne $Name) { throw 'alias' }
        return $item
    } finally { [Array]::Clear($plain, 0, $plain.Length) }
}

function Assert-VaultOutputPipe {
    if (![Console]::IsOutputRedirected) { throw 'stdout' }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class QaOutput {
    [DllImport("kernel32.dll")] private static extern IntPtr GetStdHandle(int handle);
    [DllImport("kernel32.dll")] private static extern uint GetFileType(IntPtr handle);
    public static bool IsPipe() => GetFileType(GetStdHandle(-11)) == 3;
}
'@
    if (![QaOutput]::IsPipe()) { throw 'pipe' }
}

function Clear-VaultClipboard {
    if (!$script:clipboardDigest) { return }
    # Compare inside the clipboard lock so a new user copy cannot be erased between check and clear.
    if ([QaClipboard]::ClearMatching($script:clipboardDigest)) {
        $script:clipboardDigest = $null
        $script:status.Text = 'El tiempo para pegar terminó. Las demás copias se conservan.'
    }
}

function Set-VaultClipboard([string]$Text, [string]$Label) {
    $data = [Windows.Forms.DataObject]::new()
    $data.SetText($Text, [Windows.Forms.TextDataFormat]::UnicodeText)
    $data.SetData('ExcludeClipboardContentFromMonitorProcessing', [IO.MemoryStream]::new([byte[]]::new(4)))
    $data.SetData('CanIncludeInClipboardHistory', [IO.MemoryStream]::new([byte[]]::new(4)))
    $data.SetData('CanUploadToCloudClipboard', [IO.MemoryStream]::new([byte[]]::new(4)))
    [Windows.Forms.Clipboard]::SetDataObject($data, $true, 5, 100)
    $script:clipboardDigest = [QaClipboard]::Digest($Text)
    $script:deadline = [DateTimeOffset]::UtcNow.AddSeconds(60)
    $script:status.Text = "$Label copiado. Pégalo en los próximos 60 segundos."
}

function Copy-VaultAccess($List, [string]$Role) {
    try {
        $item = Get-VaultRecord $List.SelectedItem.Name
        if ($Role -ceq 'operator' -and $item.role -ceq 'administrator') {
            $answer = [Windows.Forms.MessageBox]::Show($script:window,
                'Contraseña inicial de administración. Da acceso a todos los sitios. Si ya la cambiaste, usa tu contraseña actual. ¿Copiar la inicial?',
                'Acceso privado de Cognito', 'YesNo', 'Warning', 'Button2')
            if ($answer -eq 'Yes') { Set-VaultClipboard $item.code 'Contraseña inicial' }
            return
        }
        if ($item.role -cne $Role -or $item.expires -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) {
            $script:status.Text = 'Este acceso ya venció o cambió. Cierra y vuelve a abrir la ventana.'
            return
        }
        if ($Role -eq 'operator') {
            $answer = [Windows.Forms.MessageBox]::Show($script:window,
                'El código de revisor permite ver notas internas y cambiar tareas. No lo compartas con clientes. ¿Quieres copiarlo?',
                'Acceso de revisor', 'YesNo', 'Warning', 'Button2')
            if ($answer -ne 'Yes') { return }
        }
        Set-VaultClipboard $item.code 'Código'
    } catch { $script:status.Text = 'No fue posible copiar este acceso. Revisa su vigencia y vuelve a intentar.' }
}

function Show-VaultWindow {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
public static class QaClipboard {
    [DllImport("user32.dll")] private static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern bool EmptyClipboard();
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr block);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr block);
    public static string Digest(string text) {
        using (var sha = SHA256.Create()) return Convert.ToBase64String(sha.ComputeHash(Encoding.Unicode.GetBytes(text)));
    }
    public static bool ClearMatching(string digest) {
        if (!OpenClipboard(IntPtr.Zero)) return false;
        try {
            var handle = GetClipboardData(13);
            if (handle == IntPtr.Zero) return true;
            var ptr = GlobalLock(handle);
            if (ptr == IntPtr.Zero) return false;
            bool matches;
            try { matches = Digest(Marshal.PtrToStringUni(ptr) ?? "") == digest; }
            finally { GlobalUnlock(handle); }
            return !matches || EmptyClipboard();
        } finally { CloseClipboard(); }
    }
}
'@
    [Windows.Forms.Application]::EnableVisualStyles()
    $script:clipboardDigest = $null
    $script:window = [Windows.Forms.Form]::new()
    $window.Text = 'ZooLanding QA · Accesos de pruebas'
    $window.StartPosition = 'CenterScreen'
    $window.FormBorderStyle = 'FixedDialog'
    $window.MaximizeBox = $false
    $window.AutoScaleMode = 'Dpi'
    $window.Font = [Drawing.Font]::new('Segoe UI', 10)
    $window.ClientSize = [Drawing.Size]::new(640, 454)
    $window.BackColor = [Drawing.Color]::White
    function New-VaultControl([string]$Kind, [string]$Text, $X, $Y, $W, $H) {
        $control = New-Object -TypeName "System.Windows.Forms.$Kind"
        $control.SetBounds($X, $Y, $W, $H)
        $control.Text = $Text
        if ($Kind -eq 'Button') { $control.UseVisualStyleBackColor = $true }
        $window.Controls.Add($control)
        return $control
    }
    $heading = New-VaultControl Label 'Accesos de pruebas' 24 18 590 36
    $heading.Font = [Drawing.Font]::new('Segoe UI', 16, [Drawing.FontStyle]::Bold)
    $null = New-VaultControl Label 'ZooBeriah Systems  ·  Elige el alias y comprueba la fecha de vencimiento local.' 24 61 596 28
    $null = New-VaultControl Label 'Cliente' 24 100 295 24
    $null = New-VaultControl Label 'Administrador o revisor' 328 100 290 24
    $clients = New-VaultControl ComboBox '' 24 126 285 30
    $reviewers = New-VaultControl ComboBox '' 328 126 286 30
    foreach ($list in @($clients, $reviewers)) {
        $list.DropDownStyle = 'DropDownList'
        $list.DisplayMember = 'Label'
    }
    foreach ($file in (Get-ChildItem -LiteralPath $script:vault -File -Filter 'access-*.dpapi' | Sort-Object Name)) {
        try {
            $item = Get-VaultRecord ($file.BaseName.Substring(7))
            if ($item.role -ceq 'administrator') {
                $null = $reviewers.Items.Add([pscustomobject]@{ Name = $item.alias; Label = "$($item.alias) · Cognito" })
                $item = $null
                continue
            }
            if ($item.expires -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) { continue }
            $list = if ($item.role -eq 'reporter') { $clients } else { $reviewers }
            $date = [DateTimeOffset]::FromUnixTimeSeconds($item.expires).ToLocalTime().ToString('dd/MM/yyyy HH:mm')
            $null = $list.Items.Add([pscustomobject]@{ Name = $item.alias; Label = "$($item.alias) · $date" })
            $item = $null
        } catch { continue }
    }
    $clientCopy = New-VaultControl Button 'Copiar código de cliente' 24 166 285 40
    $reviewCopy = New-VaultControl Button 'Copiar acceso de revisor' 328 166 286 40
    $link = New-VaultControl Button 'Copiar enlace de la página' 24 215 285 40
    $open = New-VaultControl Button 'Abrir tablero de revisión' 328 215 286 40
    $clientCopy.Enabled = $clients.Items.Count -gt 0
    $reviewCopy.Enabled = $reviewers.Items.Count -gt 0
    if ($clientCopy.Enabled) { $clients.SelectedIndex = 0 } else { $clientCopy.Text = 'Sin códigos de cliente vigentes' }
    if ($reviewCopy.Enabled) { $reviewers.SelectedIndex = 0 } else { $reviewCopy.Text = 'Sin códigos de revisor vigentes' }
    $clientCopy.Add_Click({ Copy-VaultAccess $clients 'reporter' })
    $reviewCopy.Add_Click({ Copy-VaultAccess $reviewers 'operator' })
    $link.Add_Click({
        try { Set-VaultClipboard 'https://test.zoolandingpage.com.mx/?draftDomain=zooberiahsystems.com&qa=send' 'Enlace' }
        catch { $script:status.Text = 'No se pudo copiar el enlace. Vuelve a intentar.' }
    })
    $open.Add_Click({
        try {
            $endpoint = aws cloudformation describe-stacks --region us-east-1 --stack-name zoolanding-qa-testing --query "Stacks[0].Outputs[?OutputKey=='ApiOrigin'].OutputValue" --output text --no-cli-pager 2>$null
            if ($LASTEXITCODE -ne 0 -or $endpoint -cnotmatch '\Ahttps://[a-z][a-z0-9-]+(\.[a-z0-9-]+)+\z') { throw 'portal' }
            $info = [Diagnostics.ProcessStartInfo]::new("$endpoint/board?project=zooberiah")
            $info.UseShellExecute = $true
            $null = [Diagnostics.Process]::Start($info)
        } catch { $script:status.Text = 'No se pudo abrir el navegador predeterminado.' }
    })
    $script:status = New-VaultControl Label 'Comparte con el cliente únicamente su código y el enlace de la página.' 24 279 590 48
    $null = New-VaultControl Label 'El portapapeles se borra en 60 segundos o al cerrar, solo si el contenido sigue igual. Desactiva el historial y la sincronización de Windows antes de copiar códigos. Otras aplicaciones pueden conservar copias.' 24 333 590 104
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 500
    $timer.Add_Tick({ if ($script:clipboardDigest -and [DateTimeOffset]::UtcNow -ge $script:deadline) { Clear-VaultClipboard } })
    $window.Add_FormClosing({
        param($sender, $eventArgs)
        Clear-VaultClipboard
        if ($script:clipboardDigest) {
            $eventArgs.Cancel = $true
            $script:status.Text = 'El portapapeles está ocupado. Intenta cerrar de nuevo.'
        }
    })
    try { $timer.Start(); $null = $window.ShowDialog() }
    finally { $timer.Dispose(); $window.Dispose() }
}

try {
    if (!$IsWindows -or ![IO.Path]::IsPathFullyQualified($env:LOCALAPPDATA) -or
        $env:LOCALAPPDATA.StartsWith('\\')) { throw 'platform' }
    $script:vault = [IO.Path]::GetFullPath([IO.Path]::Combine($env:LOCALAPPDATA, 'ZooLandingQA', 'testing'))
    $repo = [IO.Path]::GetFullPath([IO.Path]::Combine($PSScriptRoot, '..')) + [IO.Path]::DirectorySeparatorChar
    if ($script:vault.StartsWith($repo, [StringComparison]::OrdinalIgnoreCase)) { throw 'path' }
    foreach ($dir in @([IO.Path]::GetDirectoryName($script:vault), $script:vault)) {
        if ($Action -in @('Store', 'UI')) { $null = [IO.Directory]::CreateDirectory($dir) }
        if ([IO.File]::GetAttributes($dir) -band [IO.FileAttributes]::ReparsePoint) { throw 'link' }
    }
    switch ($Action) {
        'Store' { Save-VaultRecord }
        'Read' {
            Assert-VaultOutputPipe
            $record = Get-VaultRecord $AliasName
            if ($record.role -ceq 'administrator') { throw 'interactive only' }
            [Console]::Out.Write(($record | ConvertTo-Json -Compress))
        }
        'Forget' {
            $path = Get-VaultPath $AliasName
            if (![IO.File]::Exists($path)) { throw 'absent' }
            [IO.File]::Delete($path)
        }
        'UI' { Show-VaultWindow }
    }
} catch {
    # Intentionally discard underlying exceptions which can include payloads or paths.
    [Console]::Error.WriteLine('No se pudo completar la operación local de accesos.')
    exit 1
}
