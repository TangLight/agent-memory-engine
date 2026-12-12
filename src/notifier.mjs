import { spawnSync } from 'node:child_process';
import os from 'node:os';

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sendDesktopNotification(title, message, level = 'info') {
  if (os.platform() !== 'win32') {
    return { sent: false, reason: 'non-windows' };
  }

  const safeTitle = escapeXml(title);
  const safeMsg = escapeXml(message);

  // Uses native WinRT ToastNotificationManager with PowerShell EncodedCommand (UTF-16LE) so Chinese never garbles
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xmlStr = @"
<toast>
  <visual>
    <binding template="ToastGeneric">
      <text>${safeTitle}</text>
      <text>${safeMsg}</text>
    </binding>
  </visual>
</toast>
"@
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($xmlStr)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Windows PowerShell')
$notifier.Show($toast)
if (-not $?) {
  Add-Type -AssemblyName System.Windows.Forms
  $notify = New-Object System.Windows.Forms.NotifyIcon
  $notify.Icon = [System.Drawing.SystemIcons]::${level === 'error' ? 'Warning' : 'Information'}
  $notify.Visible = $true
  $notify.ShowBalloonTip(5000, '${safeTitle.replace(/'/g, "''")}', '${safeMsg.replace(/'/g, "''")}', [System.Windows.Forms.ToolTipIcon]::${level === 'error' ? 'Warning' : 'Info'})
  Start-Sleep -Milliseconds 1500
  $notify.Dispose()
}
`;

  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
    { timeout: 10000, windowsHide: true }
  );

  return {
    sent: res.status === 0,
    exitCode: res.status
  };
}
