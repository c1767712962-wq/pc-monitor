# pc-monitor

Claude Code 的一个小 mod：在输入框上方显示一行本机状态，用迷你进度条表示负载，每 30 秒刷新一次。

A tiny Claude Code mod: one line above the prompt with live PC stats as mini bars (CPU, memory, GPU, network), refreshed every 30 s. Windows only.

```text
CPU ▰▱▱▱▱▱ 11% 60°C  │  内存 ▰▰▰▰▱▱ 21.2/31.7G  │  显卡 ▰▱▱▱▱▱ 10% 4W 50°C  显存 2.8/8G  │  网 ↓4K/s ↑15K/s
```

## 显示什么

| 项 | 来源 | 变色 |
| --- | --- | --- |
| CPU 占用 | `Win32_Processor.LoadPercentage` | ≥85% 黄 |
| CPU 温度 | ACPI 温度区（`Win32_PerfFormattedData_Counters_ThermalZoneInformation`）取最高值 | ≥85°C 黄，≥95°C 红 |
| 降频 | 温度区的 `PercentPassiveLimit` < 100 或有降频原因 | 出现时红色「降频」 |
| 内存 | `Win32_OperatingSystem` | ≥85% 黄 |
| 显卡占用、功耗、温度、显存 | `nvidia-smi` | 占用 ≥85% 黄，温度 ≥85°C 黄，显存 ≥90% 黄 |
| 网速 | `Win32_PerfRawData_Tcpip_NetworkInterface`，两次采样之差，取最忙的一块网卡 | — |
| C 盘剩余（可选，默认关） | `System.IO.DriveInfo` | <50G 黄 |
| 距上次蓝屏（可选，默认关） | 系统日志 WER 1001，每 10 分钟读一次 | 24 小时内红 |

## 限制

- **只支持 Windows**：采集用的是 PowerShell 5.1 和 CIM。
- **显卡几项需要 NVIDIA 显卡**，并且 `nvidia-smi` 在 PATH 里；没有就不显示这一段。
- **CPU 温度不是核心温度**：读的是主板/EC 报给系统的温度区，不需要管理员权限，也不用装驱动，但通常比核心温度低、反应慢。要读核心温度得用 LibreHardwareMonitor 这类带内核驱动的工具，本 mod 不做。
- **网速是 30 秒内的平均值**，加载后第一次采集显示「…」。不把多块网卡加起来，是因为代理或 VPN 的虚拟网卡会把同一份流量再算一遍。
- 每次采集起一个 PowerShell 进程，实测约 2 秒、0.7 秒 CPU 时间。

## 安装

在终端里的 Claude Code 会话输入：

```text
/plugin install pc-monitor --marketplace c1767712962-wq/pc-monitor
```

问 `Add marketplace?` 时输入 `y`，然后选安装范围（默认 user 回车即可），接着可以设置下面两个选项。

或者在 shell 里：

```text
claude plugin install pc-monitor --marketplace c1767712962-wq/pc-monitor
```

在 Claude 桌面版里（`/plugin` 不可用）：点输入框旁边的 +，选 Plugins，Add marketplace 填 `c1767712962-wq/pc-monitor`，再 Add plugin。

## 选项

| 选项 | 默认 | 说明 |
| --- | --- | --- |
| `showDisk` | `false` | 显示 C 盘剩余空间 |
| `showBsod` | `false` | 显示距上次蓝屏；关着时也不读系统日志 |

可以在 `/config` 里改，或者写进 `~/.claude/settings.json`：

```json
{
  "pluginConfigs": {
    "pc-monitor": { "options": { "showDisk": false, "showBsod": true } }
  }
}
```

## 开发

```text
claude plugin validate .
claude plugin test .
```

## 许可证

MIT
