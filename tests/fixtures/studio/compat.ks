; 旧稿 🌧 保留空格和引号。注释里的 [jump target="*forest"] 不应被重写。
[macro old_line args="name"]
    [ch text="旧版车站广播"]
[endmacro]
[iscript]
    local sample = '[jump target="*forest"]' -- Lua 内是字符串
[endscript]
*start
  [jump target="*forest"]
*forest
[ch text="梅花车票"]
[p]
[end]
*alternate
[ch text="末班车"]
[p]
[end]
*dynamic
[jump target="$f.route"]
[end]
*duplicate
[old_plugin_command payload="扩展命令 🚉"]
[end]
*duplicate
[ch text="重复标签，禁止静默选中。"]
[end]
