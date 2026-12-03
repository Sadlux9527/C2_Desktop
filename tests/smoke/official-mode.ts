import { runningModeKey } from "../../src/core/transport";

// 这些冒烟页测试官方通道，在加载 bridge 前为本窗口选定运行模式。
sessionStorage.setItem(runningModeKey, "official");
