// Operating-system native folder picker wrapper. Only the local controller
// invokes this process and reads the chosen absolute host path.
import { spawn } from 'node:child_process';

function runPickerCommand(program, args, { cwd, onActiveChildChange } = {}) {
  return new Promise((resolveResult) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(value);
    };
    const child = spawn(program, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    onActiveChildChange?.(child, null);
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish({ code: 124, stdout, stderr });
    }, 5 * 60 * 1000);
    timer.unref();
    child.stdout.on('data', (chunk) => { stdout = `${stdout}${chunk.toString('utf8')}`.slice(0, 16_384); });
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk.toString('utf8')}`.slice(0, 16_384); });
    child.once('error', (error) => {
      onActiveChildChange?.(null, child);
      finish({ code: 127, stdout, stderr: '', spawnError: error.code });
    });
    child.once('close', (code) => {
      onActiveChildChange?.(null, child);
      finish({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function chooseDirectoryWithNativeDialog(language = 'en', { cwd = process.cwd(), onActiveChildChange } = {}) {
  const pickerTitle = language === 'zh' ? '选择要挂载到 Remote Device 的文件夹' : 'Choose a folder to mount in Remote Device';
  let result;
  if (process.platform === 'darwin') {
    result = await runPickerCommand('osascript', [
      '-e', `POSIX path of (choose folder with prompt "${pickerTitle}")`,
    ], { cwd, onActiveChildChange });
  } else if (process.platform === 'win32') {
    const script = `[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.FolderBrowserDialog; $dialog.Description = "${pickerTitle}"; try { $result = $dialog.ShowDialog(); if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dialog.SelectedPath) } } finally { $dialog.Dispose() }`;
    result = await runPickerCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], { cwd, onActiveChildChange });
  } else if (process.platform === 'linux') {
    result = await runPickerCommand('zenity', ['--file-selection', '--directory', `--title=${pickerTitle}`], { cwd, onActiveChildChange });
    if (result.spawnError === 'ENOENT') {
      result = await runPickerCommand('kdialog', ['--getexistingdirectory', '.', '--title', pickerTitle], { cwd, onActiveChildChange });
      if (result.spawnError === 'ENOENT') {
        throw new Error('Linux 桌面文件夹选择器不可用；安装 zenity 或 kdialog 后重试，或使用 CLI 固定工作区。');
      }
    }
  } else {
    throw new Error('当前操作系统没有受支持的系统文件夹选择器。');
  }

  if (result.spawnError) {
    throw new Error(process.platform === 'darwin'
      ? '无法打开 macOS 文件夹选择器。'
      : process.platform === 'win32'
        ? '无法打开 Windows 文件夹选择器。'
        : '无法打开 Linux 文件夹选择器。');
  }
  if (result.code === 124) throw new Error('文件夹选择超时，请重新选择。');
  if (result.code !== 0) {
    if (result.code === 1 && (!result.stderr.trim() || /cancel|cancelled|user canceled/i.test(result.stderr))) return null;
    throw new Error('系统文件夹选择器未能完成；请确认桌面会话可用后重试。');
  }
  const selected = result.stdout.replace(/[\r\n]+$/, '');
  return selected || null;
}
