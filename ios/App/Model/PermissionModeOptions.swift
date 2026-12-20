import Foundation

/// Permission-mode copy, which depends on the runtime: the same saved mode means
/// different things in Claude Code and Codex.
enum PermissionModeOptions {
    struct Option {
        let mode: String
        let title: String
        let detail: String
    }

    static func options(runtime: String?, bypassAllowed: Bool = true) -> [Option] {
        let all = buildOptions(runtime: runtime)
        return bypassAllowed ? all : all.filter { $0.mode != "bypass" }
    }

    /// Map legacy wire values (`ask`, `acceptEdits`, etc.) onto the 3-tier model.
    static func normalize(_ mode: String) -> String {
        switch mode {
        case "readOnly", "plan": return "readOnly"
        case "bypass", "bypassPermissions": return "bypass"
        case "auto", "ask", "acceptEdits", "default": return "auto"
        default: return "auto"
        }
    }

    /// A server-strict daemon silently downgrades bypass; mirror that in the UI.
    static func clamp(_ mode: String, bypassAllowed: Bool) -> String {
        let normalized = normalize(mode)
        return !bypassAllowed && normalized == "bypass" ? "auto" : normalized
    }

    static func label(for mode: String) -> String {
        switch mode {
        case "readOnly", "plan": return "Read-only"
        case "auto", "ask", "acceptEdits", "default": return "Auto"
        case "bypass", "bypassPermissions": return "Bypass"
        default: return mode
        }
    }

    private static func buildOptions(runtime: String?) -> [Option] {
        switch runtime {
        case "codex":
            return [
                Option(
                    mode: "readOnly",
                    title: "Read-only",
                    detail: "只读分析与查代码，禁止改文件与执行写命令"
                ),
                Option(
                    mode: "auto",
                    title: "Auto",
                    detail: "常规开发、联网与常用 MCP 自动放行；高危/不可逆命令仍需审批"
                ),
                Option(
                    mode: "bypass",
                    title: "Bypass",
                    detail: "关闭沙箱并跳过全部工具审批（高风险）"
                ),
            ]
        case "deepseek":
            return [
                Option(mode: "readOnly", title: "Read-only", detail: "只读沙箱；可分析代码与联网查询，禁止写入与写命令"),
                Option(mode: "auto", title: "Auto", detail: "工作区读写、常规命令与常用 MCP 自动放行；高危命令仍需审批"),
                Option(mode: "bypass", title: "Bypass", detail: "关闭沙箱并跳过全部工具审批（高风险）"),
            ]
        case "antigravity":
            return [
                Option(mode: "readOnly", title: "Read-only", detail: "仅只读分析、检索与联网；禁止修改文件与执行写命令"),
                Option(mode: "auto", title: "Auto", detail: "常规编辑、开发命令、联网与常用 MCP 自动放行；高危命令仍需审批"),
                Option(mode: "bypass", title: "Bypass", detail: "自动放行全部工具审批（高风险）"),
            ]
        case "claude":
            return [
                Option(mode: "readOnly", title: "Read-only", detail: "只读分析与规划；禁止修改文件与执行写命令"),
                Option(mode: "auto", title: "Auto", detail: "编辑、常规命令、联网与常用 MCP 自动放行；高危命令仍需审批"),
                Option(mode: "bypass", title: "Bypass", detail: "全部工具直接放行（高风险）"),
            ]
        case "builtin":
            return [
                Option(mode: "readOnly", title: "Read-only", detail: "只读模式；不挂载写工具，禁止改文件与执行写命令"),
                Option(mode: "auto", title: "Auto", detail: "工作区内读写、常规命令、联网与常用 MCP 自动放行；高危命令仍需审批"),
                Option(mode: "bypass", title: "Bypass", detail: "全路径读写且跳过全部审批（极高风险）"),
            ]
        default:
            return [
                Option(
                    mode: "readOnly",
                    title: "Read-only",
                    detail: "只读分析与规划；禁止修改文件与执行写命令"
                ),
                Option(
                    mode: "auto",
                    title: "Auto",
                    detail: "常规开发、测试、联网与常用 MCP 自动放行；仅高危/不可逆命令需审批"
                ),
                Option(mode: "bypass", title: "Bypass", detail: "跳过全部工具审批（高风险）"),
            ]
        }
    }

    static func title(for mode: String) -> String {
        label(for: mode)
    }
}
