import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { plugins, executePlugin } from "../plugins";
import type { PluginContext, IndexStatus, DatabaseBackupInfo, PluginUsage } from "../types";
import { tauriApi } from "../api/tauri";
import { isMacOS } from "../utils/platformUtils";
import { listen, emit } from "@tauri-apps/api/event";
import { OllamaSettingsPage, SystemSettingsPage, AboutSettingsPage, LauncherSettingsPage, BrowserRulesSettingsPage } from "./SettingsPages";
import { fetchUsersCount, fetchDailyUserCounts } from "../api/events";
import { ConfirmDialog } from "./ConfirmDialog";
import { AppIndexList } from "./AppIndexList";
import { FileHistoryPanel } from "./FileHistoryPanel";
import { formatSimpleDateTime } from "../utils/dateUtils";
import { formatBytes, withTimeout } from "../utils/formatUtils";
import { PluginsTab } from "./AppCenterContent/PluginsTab";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  Filler,
} from "chart.js";
import { Line } from "react-chartjs-2";

// 注册 Chart.js 组件
ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  Tooltip,
  Legend,
  Filler
);

// Icon extraction failure marker 和相关函数已移至 AppIndexList 组件

// 菜单分类类型
type MenuCategory = "plugins" | "settings" | "about" | "index" | "statistics" | "browser_rules";

// 设置子页面类型
type SettingsPage = "system" | "launcher" | "ollama";

// 设置接口
interface Settings {
  ollama: {
    model: string;
    base_url: string;
  };
  startup_enabled?: boolean;
  result_style?: "compact" | "soft" | "skeuomorphic";
  close_on_blur?: boolean;
  clipboard_toast_enabled?: boolean;
  clipboard_toast_urls?: boolean;
  clipboard_toast_paths?: boolean;
  clipboard_toast_seconds?: number;
  search_engines?: Array<{
    prefix: string;
    url: string;
    name: string;
  }>;
  browser_rules?: Array<{
    pattern: string;
    browser: string;
    enabled: boolean;
  }>;
}

interface MenuItem {
  id: MenuCategory;
  name: string;
  icon: JSX.Element;
}

const menuItems: MenuItem[] = [
  {
    id: "plugins",
    name: "插件",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
      </svg>
    ),
  },
  {
    id: "index",
    name: "数据管理",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5h18M3 12h18M3 19h18" />
      </svg>
    ),
  },
  {
    id: "statistics",
    name: "统计",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16h3V9H4v7zM10.5 16h3V5h-3v11zM17 16h3v-5h-3v5z" />
      </svg>
    ),
  },
  {
    id: "settings",
    name: "设置",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
      </svg>
    ),
  },
  {
    id: "browser_rules",
    name: "浏览器路由",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
  {
    id: "about",
    name: "关于",
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
      </svg>
    ),
  },
];

interface AppCenterContentProps {
  onPluginClick?: (pluginId: string) => Promise<void>;
  onClose?: () => void;
  /** 从启动器传入：打开应用索引列表并预填搜索（同名） */
  openAppIndexWithSearch?: string | null;
  onOpenAppIndexSearchConsumed?: () => void;
}

export function AppCenterContent({
  onPluginClick,
  onClose: _onClose,
  openAppIndexWithSearch,
  onOpenAppIndexSearchConsumed,
}: AppCenterContentProps) {
  // 从 localStorage 读取上次的标签页，默认为 "plugins"
  const [activeCategory, setActiveCategory] = useState<MenuCategory>(() => {
    const savedCategory = localStorage.getItem("appcenter:last-category");
    // 验证保存的值是否有效
    const validCategories: MenuCategory[] = ["plugins", "settings", "about", "index", "statistics", "browser_rules"];
    if (savedCategory && validCategories.includes(savedCategory as MenuCategory)) {
      return savedCategory as MenuCategory;
    }
    return "plugins";
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [isLoadingIndex, setIsLoadingIndex] = useState(false);
  const [indexError, setIndexError] = useState<string | null>(null);
  const [isAppIndexModalOpen, setIsAppIndexModalOpen] = useState(false);
  const [fileHistoryRefreshKey, setFileHistoryRefreshKey] = useState(0);
  const [isBackingUpDb, setIsBackingUpDb] = useState(false);
  const [backupMessage, setBackupMessage] = useState<string | null>(null);
  const [backupList, setBackupList] = useState<DatabaseBackupInfo[]>([]);
  const [backupDir, setBackupDir] = useState<string>("");
  const [isLoadingBackups, setIsLoadingBackups] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [restoringBackup, setRestoringBackup] = useState<string | null>(null);
  const [deletingBackup, setDeletingBackup] = useState<string | null>(null);
  const [restoreConfirmPath, setRestoreConfirmPath] = useState<string | null>(null);
  const [deleteBackupConfirmPath, setDeleteBackupConfirmPath] = useState<string | null>(null);
  const [isRescanConfirmOpen, setIsRescanConfirmOpen] = useState(false);
  const [isMac, setIsMac] = useState(false);
  
  // 应用快捷键相关状态（需要在父组件管理，以便在其他地方使用）
  const [appHotkeys, setAppHotkeys] = useState<Record<string, { modifiers: string[]; key: string }>>({});
  
  // 设置相关状态
  const [activeSettingsPage, setActiveSettingsPage] = useState<SettingsPage>("system");
  const [settings, setSettings] = useState<Settings>({
    ollama: {
      model: "llama2",
      base_url: "http://localhost:11434",
    },
    startup_enabled: false,
    result_style: "skeuomorphic",
    close_on_blur: true,
  });
  const [isLoadingSettings, setIsLoadingSettings] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);
  const [isListingModels, setIsListingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const hasLoadedSettingsRef = useRef(false);
  // 标记当前是否正在应用后端加载的设置，避免立即触发自动保存
  const isApplyingSettingsRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const [usersCount, setUsersCount] = useState<number | null>(null);
  const [isLoadingUsersCount, setIsLoadingUsersCount] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const ALL_TIME_FROM = "1970-01-01"; // 用于覆盖后端默认 7 天范围，统计全部时间
  const [todayActiveUsers, setTodayActiveUsers] = useState<number | null>(null);
  const [isLoadingTodayActiveUsers, setIsLoadingTodayActiveUsers] = useState(false);
  const [todayActiveUsersError, setTodayActiveUsersError] = useState<string | null>(null);
  const [dailyUserCounts, setDailyUserCounts] = useState<
    Array<{ date: string; count: number }>
  >([]);
  const [isLoadingDailyUserCounts, setIsLoadingDailyUserCounts] = useState(false);
  const [dailyUserCountsError, setDailyUserCountsError] = useState<string | null>(null);
  const [pluginUsage, setPluginUsage] = useState<PluginUsage[]>([]);
  const [isLoadingPluginUsage, setIsLoadingPluginUsage] = useState(false);
  const [pluginUsageError, setPluginUsageError] = useState<string | null>(null);
  const pluginUsageTimeoutRef = useRef<number | null>(null);
  const hasLoadedPluginUsageRef = useRef(false);

  const formatTimestamp = (timestamp?: number | null) => {
    if (!timestamp) return "暂无";
    return formatSimpleDateTime(timestamp);
  };

  // 获取今天的日期字符串（格式：YYYY-MM-DD）
  const getTodayDateString = useCallback(() => {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, "0");
    const day = String(today.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }, []);

  const loadUsersCount = useCallback(
    async (fromOverride?: string, toOverride?: string) => {
      setIsLoadingUsersCount(true);
      setStatsError(null);
      const normalizedFrom = fromOverride?.trim() || ALL_TIME_FROM;
      const normalizedTo = toOverride?.trim() || undefined;

      try {
        const count = await fetchUsersCount(normalizedFrom, normalizedTo);
        setUsersCount(count);
      } catch (error) {
        const message = error instanceof Error ? error.message : "获取失败";
        setStatsError(message);
      } finally {
        setIsLoadingUsersCount(false);
      }
    },
    []
  );

  const loadTodayActiveUsers = useCallback(async () => {
    setIsLoadingTodayActiveUsers(true);
    setTodayActiveUsersError(null);
    const today = getTodayDateString();

    try {
      const count = await fetchUsersCount(today, today);
      setTodayActiveUsers(count);
    } catch (error) {
      const message = error instanceof Error ? error.message : "获取失败";
      setTodayActiveUsersError(message);
    } finally {
      setIsLoadingTodayActiveUsers(false);
    }
  }, [getTodayDateString]);

  // 获取过去7天的日期范围
  const getLast7DaysRange = useCallback(() => {
    const today = new Date();
    const to = getTodayDateString();
    const fromDate = new Date(today);
    fromDate.setDate(today.getDate() - 6); // 过去7天（包含今天）
    const year = fromDate.getFullYear();
    const month = String(fromDate.getMonth() + 1).padStart(2, "0");
    const day = String(fromDate.getDate()).padStart(2, "0");
    const from = `${year}-${month}-${day}`;
    return { from, to };
  }, [getTodayDateString]);

  const loadDailyUserCounts = useCallback(async () => {
    setIsLoadingDailyUserCounts(true);
    setDailyUserCountsError(null);

    try {
      const { from, to } = getLast7DaysRange();
      const data = await fetchDailyUserCounts(from, to);
      setDailyUserCounts(data);
    } catch (error) {
      const message = error instanceof Error ? error.message : "获取失败";
      setDailyUserCountsError(message);
    } finally {
      setIsLoadingDailyUserCounts(false);
    }
  }, [getLast7DaysRange]);

  const pluginNameMap = useMemo(() => {
    const map = new Map<string, string>();
    plugins.forEach((plugin) => {
      map.set(plugin.id, plugin.name);
    });
    return map;
  }, []);

  const loadPluginUsage = useCallback(async () => {
    setIsLoadingPluginUsage(true);
    setPluginUsageError(null);
    const timeoutMs = 8000;
    console.log("[statistics] load plugin usage start");
    try {
      const usage = await Promise.race([
        tauriApi.getPluginUsage(),
        new Promise<PluginUsage[]>((_, reject) =>
          setTimeout(() => reject(new Error("加载超时，请重试")), timeoutMs)
        ),
      ]);
      console.log("[statistics] load plugin usage success", usage);
      setPluginUsage(usage);
    } catch (error: any) {
      console.warn("[statistics] failed to load plugin usage", error);
      console.log("[statistics] plugin usage error detail", error);
      setPluginUsageError(error?.message || "加载插件使用数据失败");
    } finally {
      console.log("[statistics] load plugin usage end");
      setIsLoadingPluginUsage(false);
    }
  }, []);

  useEffect(() => {
    isMacOS().then(setIsMac);
  }, []);

  useEffect(() => {
    if (isLoadingPluginUsage) {
      if (pluginUsageTimeoutRef.current) {
        window.clearTimeout(pluginUsageTimeoutRef.current);
      }
      pluginUsageTimeoutRef.current = window.setTimeout(() => {
        setIsLoadingPluginUsage(false);
        setPluginUsageError((prev) => prev || "加载超时，请重试或检查本地服务");
      }, 12000);
    } else if (pluginUsageTimeoutRef.current) {
      window.clearTimeout(pluginUsageTimeoutRef.current);
      pluginUsageTimeoutRef.current = null;
    }
    return () => {
      if (pluginUsageTimeoutRef.current) {
        window.clearTimeout(pluginUsageTimeoutRef.current);
        pluginUsageTimeoutRef.current = null;
      }
    };
  }, [isLoadingPluginUsage]);

  useEffect(() => {
    if (activeCategory === "statistics" && usersCount === null && !isLoadingUsersCount) {
      void loadUsersCount(ALL_TIME_FROM, "");
    }
  }, [ALL_TIME_FROM, activeCategory, isLoadingUsersCount, loadUsersCount, usersCount]);

  useEffect(() => {
    if (activeCategory === "statistics" && todayActiveUsers === null && !isLoadingTodayActiveUsers) {
      void loadTodayActiveUsers();
    }
  }, [activeCategory, isLoadingTodayActiveUsers, loadTodayActiveUsers, todayActiveUsers]);

  useEffect(() => {
    if (activeCategory === "statistics" && dailyUserCounts.length === 0 && !isLoadingDailyUserCounts) {
      void loadDailyUserCounts();
    }
  }, [activeCategory, isLoadingDailyUserCounts, loadDailyUserCounts, dailyUserCounts.length]);

  useEffect(() => {
    if (
      activeCategory === "statistics" &&
      !hasLoadedPluginUsageRef.current &&
      !isLoadingPluginUsage
    ) {
      hasLoadedPluginUsageRef.current = true;
      void loadPluginUsage();
    }
  }, [activeCategory, isLoadingPluginUsage, loadPluginUsage, pluginUsage.length, pluginUsageError]);

  // 检查是否需要自动跳转到关于页面（优先级高于保存的标签页）
  useEffect(() => {
    const shouldOpenToAbout = localStorage.getItem("appcenter:open-to-about");
    if (shouldOpenToAbout === "true") {
      console.log("检测到需要跳转到关于页面");
      setActiveCategory("about");
      // 清除标志
      localStorage.removeItem("appcenter:open-to-about");
    }
    const shouldOpenToBrowserRules = localStorage.getItem("appcenter:open-to-browser-rules");
    if (shouldOpenToBrowserRules === "true") {
      console.log("检测到需要跳转到浏览器路由页面");
      setActiveCategory("browser_rules");
      // 清除标志
      localStorage.removeItem("appcenter:open-to-browser-rules");
    }
  }, []);

  // 监听标签页切换，保存到 localStorage
  useEffect(() => {
    console.log(`应用中心标签页切换到: ${activeCategory}`);
    localStorage.setItem("appcenter:last-category", activeCategory);
  }, [activeCategory]);

  // 监听导航到关于页面的事件（保留用于其他场景）
  useEffect(() => {
    const unlisten = listen("appcenter:navigate-to-about", () => {
      console.log("收到导航到应用中心关于页面的事件");
      setActiveCategory("about");
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // 监听导航到浏览器路由页面的事件
  useEffect(() => {
    const unlisten = listen("appcenter:navigate-to-browser-rules", () => {
      console.log("收到导航到应用中心浏览器路由页面的事件");
      setActiveCategory("browser_rules");
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // 从启动器「查看同名索引」：打开应用索引列表弹窗
  useEffect(() => {
    if (openAppIndexWithSearch != null && openAppIndexWithSearch.trim() !== "") {
      setIsAppIndexModalOpen(true);
    }
  }, [openAppIndexWithSearch]);

  const indexSummaryCards = useMemo(
    () => {
      const everythingAvailable = indexStatus?.everything?.available;
      return [
        {
          title: isMac ? "Spotlight" : "Everything",
          value: everythingAvailable ? "可用" : "未就绪",
          helper: everythingAvailable
            ? isMac ? "macOS 内置搜索" : `版本 ${indexStatus?.everything?.version || "未知"}`
            : indexStatus?.everything?.path
              ? "已找到路径，待启动"
              : "未安装/未找到",
          tone: everythingAvailable ? "success" : "warning",
        },
        {
          title: "应用索引",
          value: `${indexStatus?.applications?.total ?? 0}`,
          helper: indexStatus?.applications?.cache_mtime
            ? `更新于 ${formatTimestamp(indexStatus.applications.cache_mtime)}`
            : "等待生成缓存",
          tone: "info",
        },
        {
          title: "文件历史",
          value: `${indexStatus?.file_history?.total ?? 0}`,
          helper: indexStatus?.file_history?.mtime
            ? `更新于 ${formatTimestamp(indexStatus.file_history.mtime)}`
            : "暂无数据",
          tone: "neutral",
        },
        {
          title: "数据库备份",
          value: `${backupList.length} 份`,
          helper: backupDir ? "已设置存储目录" : "暂未备份",
          tone: backupList.length > 0 ? "success" : "neutral",
        },
      ];
    },
    [backupDir, backupList.length, indexStatus, isMac]
  );

  // 处理插件点击
  const handlePluginClick = async (pluginId: string) => {
    if (onPluginClick) {
      await onPluginClick(pluginId);
    } else {
      // 默认行为：创建插件上下文并执行
      // 在应用中心窗口中，不关闭窗口
      const pluginContext: PluginContext = {
        setQuery: () => {},
        setSelectedIndex: () => {},
        hideLauncher: async () => {
          // 在应用中心窗口中，不关闭窗口，只作为空操作
        },
        tauriApi,
      };
      await executePlugin(pluginId, pluginContext);
      // 不自动关闭应用中心窗口
    }
  };

  const fetchIndexStatus = async () => {
    try {
      setIsLoadingIndex(true);
      setIndexError(null);
      // 添加超时保护：10秒超时（给数据库查询足够的时间）
      const data = await withTimeout(
        tauriApi.getIndexStatus(),
        10000,
        "获取索引状态超时，请重试"
      );
      setIndexStatus(data);
    } catch (error: any) {
      console.error("获取索引状态失败:", error);
      setIndexError(error?.message || "获取索引状态失败");
    } finally {
      setIsLoadingIndex(false);
    }
  };


  const loadBackupList = async () => {
    try {
      setIsLoadingBackups(true);
      setBackupError(null);
      // 添加超时保护：10秒超时
      const result = await withTimeout(
        tauriApi.getDatabaseBackups(),
        10000,
        "获取备份列表超时，请重试"
      );
      setBackupDir(result.dir);
      setBackupList(result.items);
    } catch (error: any) {
      console.error("获取备份列表失败:", error);
      setBackupError(error?.message || "获取备份列表失败");
      // 即使失败也设置空数组
      setBackupList([]);
    } finally {
      setIsLoadingBackups(false);
    }
  };

  const handleRefreshIndex = async () => {
    // 优化：先加载轻量数据，再延迟加载重量数据，避免阻塞 UI
    // 1. 立即加载索引状态（轻量数据）
    void fetchIndexStatus();
    
    // 2. 触发文件历史组件刷新
    setFileHistoryRefreshKey(prev => prev + 1);
  };

  const handleRescanApplications = () => {
    setIsRescanConfirmOpen(true);
  };

  const handleConfirmRescan = async () => {
    setIsRescanConfirmOpen(false);
    try {
      setIsLoadingIndex(true);
      await tauriApi.rescanApplications();
      await fetchIndexStatus();
    } catch (error: any) {
      console.error("重新扫描应用失败:", error);
      setIndexError(error?.message || "重新扫描应用失败");
    } finally {
      setIsLoadingIndex(false);
    }
  };

  const handleCancelRescan = () => {
    setIsRescanConfirmOpen(false);
  };

  const handleStartEverything = async () => {
    try {
      setIsLoadingIndex(true);
      await tauriApi.startEverything();
      await fetchIndexStatus();
    } catch (error: any) {
      console.error("启动 Everything 失败:", error);
      setIndexError(error?.message || "启动 Everything 失败");
    } finally {
      setIsLoadingIndex(false);
    }
  };


  const handleBackupDatabase = async () => {
    setIsBackingUpDb(true);
    setBackupMessage(null);
    try {
      const path = await tauriApi.backupDatabase();
      setBackupMessage(`备份成功：${path}`);
      await loadBackupList();
    } catch (error: any) {
      console.error("备份数据库失败:", error);
      setBackupMessage(error?.message || "备份失败");
    } finally {
      setIsBackingUpDb(false);
      setTimeout(() => setBackupMessage(null), 4000);
    }
  };

  const handleOpenBackupDir = async () => {
    if (!backupDir) return;
    try {
      await tauriApi.revealInFolder(backupDir);
    } catch (error: any) {
      console.error("打开备份目录失败:", error);
      setBackupError(error?.message || "无法打开备份目录");
      setTimeout(() => setBackupError(null), 3000);
    }
  };

  const handleCopyBackupDir = async () => {
    if (!backupDir) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(backupDir);
      }
      setBackupMessage("已复制存储路径");
    } catch (error: any) {
      console.error("复制备份目录失败:", error);
      setBackupError(error?.message || "复制失败");
    } finally {
      setTimeout(() => {
        setBackupMessage(null);
        setBackupError(null);
      }, 3000);
    }
  };

  const handleRestoreBackup = async (path: string) => {
    setRestoringBackup(path);
    setBackupError(null);
    setBackupMessage(null);
    try {
      const dest = await tauriApi.restoreDatabaseBackup(path);
      setBackupMessage(`已还原到：${dest}`);
      await Promise.all([loadBackupList(), fetchIndexStatus()]);
      // 触发文件历史组件刷新
      setFileHistoryRefreshKey(prev => prev + 1);
    } catch (error: any) {
      console.error("还原备份失败:", error);
      setBackupError(error?.message || "还原失败");
    } finally {
      setRestoringBackup(null);
      setTimeout(() => {
        setBackupMessage(null);
        setBackupError(null);
      }, 4000);
    }
  };

  const handleOpenRestoreConfirm = (path: string) => {
    setRestoreConfirmPath(path);
  };

  const handleCancelRestore = () => {
    setRestoreConfirmPath(null);
  };

  const handleConfirmRestore = async () => {
    if (!restoreConfirmPath) return;
    const path = restoreConfirmPath;
    setRestoreConfirmPath(null);
    await handleRestoreBackup(path);
  };

  const handleOpenDeleteBackupConfirm = (path: string) => {
    setDeleteBackupConfirmPath(path);
  };

  const handleCancelDeleteBackup = () => {
    setDeleteBackupConfirmPath(null);
  };

  const handleConfirmDeleteBackup = async () => {
    if (!deleteBackupConfirmPath) return;
    const path = deleteBackupConfirmPath;
    setDeleteBackupConfirmPath(null);
    await handleDeleteBackup(path);
  };

  const handleDeleteBackup = async (path: string) => {
    setDeletingBackup(path);
    setBackupError(null);
    setBackupMessage(null);
    try {
      await tauriApi.deleteDatabaseBackup(path);
      setBackupMessage("备份已删除");
      await loadBackupList();
    } catch (error: any) {
      console.error("删除备份失败:", error);
      setBackupError(error?.message || "删除失败");
    } finally {
      setDeletingBackup(null);
      setTimeout(() => {
        setBackupMessage(null);
        setBackupError(null);
      }, 4000);
    }
  };


  const handleOpenAppIndexModal = () => {
    setIsAppIndexModalOpen(true);
  };

  const handleCloseAppIndexModal = () => {
    setIsAppIndexModalOpen(false);
  };


  // 加载设置
  const loadSettings = async () => {
    try {
      setIsLoadingSettings(true);
      isApplyingSettingsRef.current = true;
      hasLoadedSettingsRef.current = false; // 重置标志，避免加载时触发自动保存
      const data = await tauriApi.getSettings();
      // 同步开机启动状态
      const startupEnabled = await tauriApi.isStartupEnabled();
      setSettings({
        ...data,
        startup_enabled: startupEnabled,
        result_style: (data.result_style as Settings["result_style"]) || (localStorage.getItem("result-style") as Settings["result_style"]) || "skeuomorphic",
        close_on_blur: data.close_on_blur ?? true,
        clipboard_toast_enabled: data.clipboard_toast_enabled ?? true,
        clipboard_toast_urls: data.clipboard_toast_urls ?? true,
        clipboard_toast_paths: data.clipboard_toast_paths ?? true,
        clipboard_toast_seconds: data.clipboard_toast_seconds ?? 6,
      });
    } catch (error) {
      console.error("Failed to load settings:", error);
    } finally {
      setIsLoadingSettings(false);
      // 延迟清除标记，确保这轮由加载触发的设置变更不会被自动保存
      // 使用 requestAnimationFrame 确保在下一个渲染周期清除
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          isApplyingSettingsRef.current = false;
          hasLoadedSettingsRef.current = true;
        });
      });
    }
  };

  // 保存设置
  const saveSettings = useCallback(async () => {
    try {
      setIsSaving(true);
      setSaveMessage("正在保存...");
      await tauriApi.saveSettings(settings);
      // 保存开机启动设置
      if (settings.startup_enabled !== undefined) {
        await tauriApi.setStartupEnabled(settings.startup_enabled);
      }
      // 本地缓存样式，避免后端旧版本未持久化时丢失
      if (settings.result_style) {
        localStorage.setItem("result-style", settings.result_style);
      }
      setSaveMessage("设置已保存");
      setTimeout(() => setSaveMessage(null), 2000);
      
      // 发送设置更新事件，通知其他窗口
      await emit("settings:updated", {});
    } catch (error) {
      console.error("Failed to save settings:", error);
      setSaveMessage("保存失败");
      setTimeout(() => setSaveMessage(null), 2000);
    } finally {
      setIsSaving(false);
    }
  }, [settings]);

  // 设置变更自动保存（防抖处理）
  useEffect(() => {
    if (isLoadingSettings) return;
    if (isApplyingSettingsRef.current) return;

    if (!hasLoadedSettingsRef.current) {
      hasLoadedSettingsRef.current = true;
      return;
    }

    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
    }

    saveTimerRef.current = window.setTimeout(() => {
      saveSettings();
    }, 400);

    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [settings, isLoadingSettings, saveSettings]);

  // 卸载时清理定时器
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  // 测试连接
  const testConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    
    try {
      const baseUrl = settings.ollama.base_url || 'http://localhost:11434';
      const model = settings.ollama.model || 'llama2';
      
      // 尝试使用 chat API 测试连接
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: model,
          messages: [
            {
              role: 'user',
              content: '你好',
            },
          ],
          stream: false,
        }),
      });

      if (!response.ok) {
        // 如果 chat API 失败，尝试使用 generate API
        const generateResponse = await fetch(`${baseUrl}/api/generate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: model,
            prompt: '你好',
            stream: false,
          }),
        });

        if (!generateResponse.ok) {
          throw new Error(`API 请求失败: ${generateResponse.status} ${generateResponse.statusText}`);
        }

        await generateResponse.json();
        setTestResult({
          success: true,
          message: `连接成功！模型 "${model}" 可用。`,
        });
      } else {
        await response.json();
        setTestResult({
          success: true,
          message: `连接成功！模型 "${model}" 可用。`,
        });
      }
    } catch (error: any) {
      console.error('测试连接失败:', error);
      const errorMessage = error.message || '未知错误';
      setTestResult({
        success: false,
        message: `连接失败: ${errorMessage}`,
      });
    } finally {
      setIsTesting(false);
    }
  };

  // 列出可用模型
  const listModels = async () => {
    setIsListingModels(true);
    setAvailableModels([]);
    
    try {
      const baseUrl = settings.ollama.base_url || 'http://localhost:11434';
      
      // 使用 Ollama API 的 /api/tags 端点获取所有已安装的模型
      const response = await fetch(`${baseUrl}/api/tags`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
        },
      });

      if (!response.ok) {
        throw new Error(`API 请求失败: ${response.status} ${response.statusText}`);
      }

      const data = await response.json();
      const models: string[] = [];
      
      if (data.models && Array.isArray(data.models)) {
        data.models.forEach((model: any) => {
          if (model.name) {
            models.push(model.name);
          }
        });
      }

      if (models.length === 0) {
        setTestResult({
          success: false,
          message: '未找到已安装的模型。请先使用 `ollama pull <model_name>` 安装模型。',
        });
      } else {
        setAvailableModels(models);
        setTestResult({
          success: true,
          message: `成功获取 ${models.length} 个可用模型。`,
        });
      }
    } catch (error: any) {
      console.error('列出模型失败:', error);
      const errorMessage = error.message || '未知错误';
      setTestResult({
        success: false,
        message: `获取模型列表失败: ${errorMessage}`,
      });
      setAvailableModels([]);
    } finally {
      setIsListingModels(false);
    }
  };

  // 打开快捷键设置
  const handleOpenHotkeySettings = async () => {
    try {
      await tauriApi.showHotkeySettings();
    } catch (error) {
      console.error("Failed to open hotkey settings:", error);
      alert("打开快捷键设置失败");
    }
  };

  // 当切换到设置分类时加载设置
  useEffect(() => {
    if (activeCategory === "settings" || activeCategory === "browser_rules") {
      loadSettings();
      
      // 监听设置刷新事件
      const unlisten = listen("settings:refresh", () => {
        loadSettings();
      });

      return () => {
        unlisten.then((fn) => fn());
      };
    }
  }, [activeCategory]);

  // 加载应用快捷键
  const loadAppHotkeys = useCallback(async () => {
    try {
      // 添加超时保护：5秒超时（这个操作通常很快）
      const hotkeys = await withTimeout(
        tauriApi.getAppHotkeys(),
        5000,
        "加载应用快捷键超时"
      );
      setAppHotkeys(hotkeys);
    } catch (error) {
      console.error("Failed to load app hotkeys:", error);
      // 即使失败也设置空对象
      setAppHotkeys({});
    }
  }, []);

  // 当切换到索引分类时加载索引状态和应用快捷键
  useEffect(() => {
    if (activeCategory === "index") {
      // 优化加载顺序：先加载轻量数据，再加载重量数据
      // 1. 先加载轻量数据（快速响应）
      void loadAppHotkeys();
      void fetchIndexStatus();
      
      // 2. 延迟加载重量数据（避免阻塞 UI）
      // 使用 setTimeout 让 UI 先渲染，再加载数据
      const timer1 = setTimeout(() => {
        void loadBackupList();
      }, 100);
      
      // 文件历史由 FileHistoryPanel 组件自己管理加载
      
      return () => {
        clearTimeout(timer1);
      };
    }
  }, [activeCategory, loadAppHotkeys]);

  // 事件监听器已移至 AppIndexList 组件



  // 渲染当前分类的内容
  const renderContent = () => {
    switch (activeCategory) {
      case "plugins":
        return <PluginsTab searchQuery={searchQuery} onPluginClick={handlePluginClick} />;
      case "index": {
        const toneClassMap: Record<string, string> = {
          success: "bg-gradient-to-br from-green-50 to-green-100/70 border-green-200",
          warning: "bg-gradient-to-br from-amber-50 to-amber-100/70 border-amber-200",
          info: "bg-gradient-to-br from-blue-50 to-blue-100/70 border-blue-200",
          neutral: "bg-gradient-to-br from-slate-50 to-slate-100/70 border-slate-200",
        };
        const skeuoSurface =
          "rounded-xl border border-[#dfe3ea] bg-[linear-gradient(145deg,#fdfdff,#eef1f6)] shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_12px_28px_rgba(0,0,0,0.08)]";
        const skeuoPanel =
          "rounded-2xl border border-[#dfe3ea] bg-[radial-gradient(circle_at_20%_20%,rgba(255,255,255,0.75),transparent_42%),radial-gradient(circle_at_80%_0%,rgba(255,255,255,0.55),transparent_38%),#f4f6f9] shadow-[0_18px_40px_rgba(0,0,0,0.12)]";
        return (
              <div className={`${skeuoPanel} space-y-4 p-5`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-lg font-semibold text-gray-900 drop-shadow-sm">数据概况</div>
                    <div className="text-sm text-gray-600">查看 Everything、应用缓存与文件历史的索引状态</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleRefreshIndex}
                      className="px-3.5 py-2 text-sm rounded-xl bg-gradient-to-br from-white to-[#f5f7fb] border border-[#e1e5ed] text-gray-800 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_8px_16px_rgba(0,0,0,0.06)] hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_12px_22px_rgba(0,0,0,0.10)] hover:-translate-y-[1px] active:translate-y-0 active:shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_6px_14px_rgba(0,0,0,0.08)] transition"
                      disabled={isLoadingIndex}
                    >
                      {isLoadingIndex ? "刷新中..." : "刷新"}
                    </button>
                    <button
                      onClick={handleRescanApplications}
                      className="px-4 py-2 text-sm rounded-xl text-green-900 bg-gradient-to-br from-emerald-50 via-emerald-50 to-emerald-100/80 border border-emerald-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_8px_14px_rgba(0,0,0,0.08)] hover:border-emerald-300 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.95),0_12px_18px_rgba(0,0,0,0.12)] hover:-translate-y-[1px] active:translate-y-0 active:shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_7px_14px_rgba(0,0,0,0.08)] transition"
                      disabled={isLoadingIndex}
                    >
                      重新扫描应用
                    </button>
                  </div>
                </div>

                {indexError && (
                  <div className="p-3 rounded-lg bg-gradient-to-r from-red-50 to-red-100/70 border border-red-200 text-sm text-red-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_8px_20px_rgba(239,68,68,0.15)]">
                    {indexError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                  {indexSummaryCards.map((card) => {
                    const toneClass = toneClassMap[card.tone] || toneClassMap.neutral;
                    return (
                      <div
                        key={card.title}
                        className={`p-4 ${skeuoSurface} ${toneClass} shadow-[inset_0_1px_0_rgba(255,255,255,0.92),0_14px_28px_rgba(0,0,0,0.12)]`}
                      >
                        <div className="text-xs font-medium uppercase tracking-wide text-gray-600">
                          {card.title}
                        </div>
                        <div className="mt-2 flex items-baseline gap-2">
                          <div className="text-2xl font-semibold text-gray-900">{card.value}</div>
                          <div className="text-xs text-gray-600 truncate">{card.helper}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className={`p-4 ${skeuoSurface}`}>
                    <div className="flex items-center justify-between mb-3">
                      <div className="font-semibold text-gray-900">{isMac ? "Spotlight 索引" : "Everything 索引"}</div>
                      <span className={`text-xs px-2 py-1 rounded-full ${indexStatus?.everything?.available ? "bg-green-50 text-green-700 border border-green-200" : "bg-yellow-50 text-yellow-700 border border-yellow-200"}`}>
                        {indexStatus?.everything?.available ? "可用" : "不可用"}
                      </span>
                    </div>
                    <div className="space-y-1 text-sm text-gray-700">
                      <div>版本：{indexStatus?.everything?.version || "未知"}</div>
                      {!isMac && <div className="break-all">路径：{indexStatus?.everything?.path || "未找到"}</div>}
                      {isMac && <div>macOS 内置搜索引擎</div>}
                      {indexStatus?.everything?.error && (
                        <div className="text-xs text-red-600">错误：{indexStatus.everything.error}</div>
                      )}
                    </div>
                    {!isMac && (
                      <div className="flex gap-2 mt-3">
                        <button
                          onClick={handleStartEverything}
                          className="px-3 py-2 text-xs rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:border-blue-300 transition"
                          disabled={isLoadingIndex}
                        >
                          启动 Everything
                        </button>
                        {!indexStatus?.everything?.available && (
                          <button
                            onClick={() => tauriApi.openEverythingDownload()}
                            className="px-3 py-2 text-xs rounded-lg bg-white text-gray-700 border border-gray-200 hover:border-gray-300 transition"
                          >
                            下载/安装
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className={`p-4 ${skeuoSurface}`}>
                    <div className="flex items-center justify-between mb-3">
                      <div className="font-semibold text-gray-900">应用索引</div>
                      <span className="text-xs px-2 py-1 rounded-full bg-gray-50 text-gray-700 border border-gray-200">
                        {indexStatus?.applications?.total ?? 0} 条
                      </span>
                    </div>
                    <div className="space-y-1 text-sm text-gray-700">
                      <div className="break-all">缓存文件：{indexStatus?.applications?.cache_file || "未生成"}</div>
                      <div>更新时间：{formatTimestamp(indexStatus?.applications?.cache_mtime)}</div>
                    </div>
                    <button
                      onClick={handleOpenAppIndexModal}
                      className="mt-3 px-3 py-2 text-xs rounded-lg bg-white text-gray-700 border border-gray-200 hover:border-gray-300 hover:shadow-sm transition w-full text-left flex items-center justify-between"
                      disabled={isLoadingIndex}
                    >
                      <span>查看索引列表</span>
                      <svg className="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                    </button>
                  </div>

                  <div className={`p-4 ${skeuoSurface} md:col-span-2`}>
                    <div className="flex items-center justify-between mb-3">
                      <div className="flex items-center gap-2">
                        <div className="font-semibold text-gray-900">数据库备份</div>
                        <button
                          type="button"
                          aria-label="备份说明"
                          title="备份包含：设置、快捷方式、文件历史、打开历史、备忘录、窗口位置；不包含：应用索引缓存(app_cache.json)、录制文件、插件目录。还原会覆盖当前数据库。"
                          className="w-6 h-6 flex items-center justify-center text-[11px] rounded-full bg-gray-100 text-gray-600 border border-gray-200 hover:border-gray-300"
                        >
                          ?
                        </button>
                      </div>
                      <span className="text-xs px-2 py-1 rounded-full bg-gray-50 text-gray-700 border border-gray-200">
                        {backupList.length} 份
                      </span>
                    </div>
                    <div className="space-y-1 text-sm text-gray-700">
                      <div className="break-all flex flex-wrap items-center gap-2">
                        <span>存储路径：{backupDir || "未生成"}</span>
                        {backupDir && (
                          <>
                            <button
                              onClick={handleOpenBackupDir}
                              className="px-2.5 py-1 text-[11px] rounded border border-gray-200 text-blue-600 hover:border-blue-300 hover:text-blue-700 transition"
                            >
                              打开
                            </button>
                            <button
                              onClick={handleCopyBackupDir}
                              className="px-2.5 py-1 text-[11px] rounded border border-gray-200 text-gray-700 hover:border-gray-300 transition"
                            >
                              复制路径
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2 items-center">
                      <button
                        onClick={loadBackupList}
                        className="px-3 py-2 text-xs rounded-lg bg-white text-gray-800 border border-gray-200 hover:border-gray-300 transition"
                        disabled={isLoadingBackups}
                      >
                        {isLoadingBackups ? "加载中..." : "刷新列表"}
                      </button>
                      <button
                        onClick={handleBackupDatabase}
                        className="px-3 py-2 text-xs rounded-lg bg-emerald-500 text-white border border-emerald-500 shadow-[0_6px_14px_rgba(16,185,129,0.2)] hover:bg-emerald-600 hover:border-emerald-600 transition"
                        disabled={isBackingUpDb}
                      >
                        {isBackingUpDb ? "备份中..." : "立即备份"}
                      </button>
                      {(backupMessage || backupError) && (
                        <div
                          className={`w-full text-xs px-3 py-2 rounded-lg border ${
                            backupError
                              ? "bg-red-50 text-red-700 border-red-200"
                              : "bg-green-50 text-green-700 border-green-200"
                          }`}
                        >
                          {backupError || backupMessage}
                        </div>
                      )}
                    </div>
                    <div className="mt-3 border-t border-gray-100 pt-3 max-h-48 overflow-auto">
                      {isLoadingBackups && <div className="text-xs text-gray-500">加载中...</div>}
                      {!isLoadingBackups && backupList.length === 0 && (
                        <div className="text-xs text-gray-500">暂无备份，点击“立即备份”生成第一份备份。</div>
                      )}
                      {!isLoadingBackups && backupList.length > 0 && (
                        <div className="space-y-2 text-xs text-gray-700">
                          {backupList.slice(0, 30).map((item) => (
                            <div
                              key={item.path}
                              className="p-2 rounded-md border border-gray-100 hover:border-gray-200 hover:bg-slate-50 transition"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <div className="font-medium text-gray-900 truncate" title={item.name}>
                                    {item.name}
                                  </div>
                                  <div className="text-gray-500 break-all text-[11px]" title={item.path}>
                                    {item.path}
                                  </div>
                                </div>
                                <div className="text-[11px] text-gray-500 whitespace-nowrap">
                                  {formatBytes(item.size)} · {formatTimestamp(item.modified)}
                                </div>
                              </div>
                              <div className="mt-2 flex items-center justify-between gap-3">
                                <div className="text-[11px] text-gray-400 truncate">
                                  更新时间 {formatTimestamp(item.modified)}
                                </div>
                                <div className="flex gap-2 shrink-0">
                                  <button
                                    onClick={() => handleOpenRestoreConfirm(item.path)}
                                    className="px-2.5 py-1 text-[11px] rounded border border-gray-200 hover:border-gray-300 text-green-700 bg-white"
                                    disabled={restoringBackup === item.path || deletingBackup === item.path}
                                  >
                                    {restoringBackup === item.path ? "还原中..." : "还原"}
                                  </button>
                                  <button
                                    onClick={() => handleOpenDeleteBackupConfirm(item.path)}
                                    className="px-2.5 py-1 text-[11px] rounded border border-gray-200 hover:border-gray-300 text-red-600 bg-white"
                                    disabled={restoringBackup === item.path || deletingBackup === item.path}
                                  >
                                    {deletingBackup === item.path ? "删除中..." : "删除"}
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                          {backupList.length > 30 && (
                            <div className="text-gray-400 text-[11px]">
                              已显示前 30 条，共 {backupList.length} 条
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <FileHistoryPanel
                    refreshKey={fileHistoryRefreshKey}
                    indexStatus={indexStatus}
                    skeuoSurface={skeuoSurface}
                    onRefresh={fetchIndexStatus}
                  />
                </div>
              </div>
        );
      }
      case "statistics": {
        const summaryCards = [
          {
            title: "用户总数",
            value: isLoadingUsersCount ? "加载中..." : usersCount !== null ? usersCount.toLocaleString() : "—",
            desc: statsError ? `获取失败：${statsError}` : "按时间范围统计去重用户数",
          },
          {
            title: "今日活跃",
            value: isLoadingTodayActiveUsers
              ? "加载中..."
              : todayActiveUsers !== null
                ? todayActiveUsers.toLocaleString()
                : "—",
            desc: todayActiveUsersError
              ? `获取失败：${todayActiveUsersError}`
              : "今日活跃用户数（去重）",
          },
        ];

        const roadmap = [
          "用户增长与活跃趋势图表",
          "核心功能/插件的使用统计",
          "渠道来源及版本分布",
          "导出报表与自定义时间范围",
        ];

        return (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-lg font-semibold text-gray-900">统计概览</div>
                <div className="text-sm text-gray-500">统计用户数、活跃度等数据</div>
              </div>
              <span className="px-2 py-1 text-xs rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                早期版本
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {summaryCards.map((card) => (
                <div key={card.title} className="p-4 rounded-xl border border-gray-200 bg-white shadow-sm">
                  <div className="text-sm text-gray-500">{card.title}</div>
                  <div className="mt-2 text-2xl font-semibold text-gray-900">{card.value}</div>
                  <div className="mt-1 text-xs text-gray-500">{card.desc}</div>
                </div>
              ))}
            </div>

            <div className="p-4 rounded-xl border border-gray-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-gray-900">每日活跃用户数趋势</div>
                  <div className="text-sm text-gray-500">过去7天的每日活跃用户数（去重）</div>
                </div>
                <div className="flex items-center gap-2">
                  {dailyUserCountsError && <span className="text-xs text-red-500">{dailyUserCountsError}</span>}
                  <button
                    onClick={() => void loadDailyUserCounts()}
                    className="px-3 py-2 text-xs rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:border-blue-300 transition disabled:opacity-50"
                    disabled={isLoadingDailyUserCounts}
                  >
                    {isLoadingDailyUserCounts ? "刷新中..." : "刷新"}
                  </button>
                </div>
              </div>

              <div className="mt-4">
                {isLoadingDailyUserCounts && <div className="text-xs text-gray-500">加载中...</div>}
                {!isLoadingDailyUserCounts && dailyUserCountsError && (
                  <div className="text-xs text-red-500">{dailyUserCountsError}</div>
                )}
                {!isLoadingDailyUserCounts && !dailyUserCountsError && dailyUserCounts.length === 0 && (
                  <div className="text-xs text-gray-500">暂无数据</div>
                )}
                {!isLoadingDailyUserCounts && dailyUserCounts.length > 0 && (
                  <div className="w-full">
                    {(() => {
                      // 确保数据按日期排序
                      const sortedData = [...dailyUserCounts].sort((a, b) => 
                        new Date(a.date).getTime() - new Date(b.date).getTime()
                      );

                      // 准备 Chart.js 数据格式
                      const labels = sortedData.map((item) => {
                        const date = new Date(item.date);
                        return date.toLocaleDateString("zh-CN", {
                          month: "short",
                          day: "numeric",
                        });
                      });

                      const data = sortedData.map((item) => item.count);

                      // Chart.js 配置
                      const chartData = {
                        labels,
                        datasets: [
                          {
                            label: "活跃用户数",
                            data,
                            borderColor: "rgb(59, 130, 246)",
                            backgroundColor: (context: any) => {
                              const ctx = context.chart.ctx;
                              const gradient = ctx.createLinearGradient(0, 0, 0, 200);
                              gradient.addColorStop(0, "rgba(59, 130, 246, 0.25)");
                              gradient.addColorStop(0.5, "rgba(59, 130, 246, 0.1)");
                              gradient.addColorStop(1, "rgba(59, 130, 246, 0)");
                              return gradient;
                            },
                            fill: true,
                            tension: 0.4,
                            pointRadius: 4,
                            pointHoverRadius: 6,
                            pointBackgroundColor: "rgb(255, 255, 255)",
                            pointBorderColor: "rgb(59, 130, 246)",
                            pointBorderWidth: 2,
                            pointHoverBackgroundColor: "rgb(59, 130, 246)",
                            pointHoverBorderColor: "rgb(255, 255, 255)",
                            pointHoverBorderWidth: 2,
                          },
                        ],
                      };

                      const chartOptions: any = {
                        responsive: true,
                        maintainAspectRatio: false,
                        plugins: {
                          legend: {
                            display: false,
                          },
                          tooltip: {
                            backgroundColor: "rgba(17, 24, 39, 0.9)",
                            padding: 12,
                            titleFont: {
                              size: 12,
                            },
                            bodyFont: {
                              size: 14,
                            },
                            titleColor: "rgb(255, 255, 255)",
                            bodyColor: "rgb(255, 255, 255)",
                            borderColor: "rgba(255, 255, 255, 0.1)",
                            borderWidth: 1,
                            displayColors: false,
                            callbacks: {
                              title: (context: any) => {
                                const index = context[0].dataIndex;
                                const date = new Date(sortedData[index].date);
                                return date.toLocaleDateString("zh-CN", {
                                  year: "numeric",
                                  month: "long",
                                  day: "numeric",
                                });
                              },
                              label: (context: any) => {
                                return `活跃用户: ${context.parsed.y.toLocaleString()} 人`;
                              },
                            },
                          },
                        },
                        scales: {
                          x: {
                            grid: {
                              display: false,
                            },
                            ticks: {
                              color: "rgb(107, 114, 128)",
                              font: {
                                size: 11,
                              },
                            },
                          },
                          y: {
                            beginAtZero: true,
                            grid: {
                              color: "rgba(229, 231, 235, 0.5)",
                              drawBorder: false,
                            },
                            ticks: {
                              color: "rgb(107, 114, 128)",
                              font: {
                                size: 11,
                              },
                              callback: function (value: any) {
                                return value.toLocaleString();
                              },
                            },
                          },
                        },
                        interaction: {
                          intersect: false,
                          mode: "index" as const,
                        },
                      };

                      return (
                        <div className="w-full bg-gradient-to-b from-gray-50/80 to-gray-50/30 rounded-2xl border border-gray-100 p-4">
                          <div style={{ height: "200px" }}>
                            <Line data={chartData} options={chartOptions} />
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 rounded-xl border border-gray-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-gray-900">插件使用次数</div>
                  <div className="text-sm text-gray-500">基于本地 SQLite 的启动次数统计，先运行任意插件后会出现数据</div>
                </div>
                <div className="flex items-center gap-2">
                  {pluginUsageError && <span className="text-xs text-red-500">{pluginUsageError}</span>}
                  <button
                    onClick={() => void loadPluginUsage()}
                    className="px-3 py-2 text-xs rounded-lg bg-blue-50 text-blue-700 border border-blue-200 hover:border-blue-300 transition disabled:opacity-50"
                    disabled={isLoadingPluginUsage}
                  >
                    {isLoadingPluginUsage ? "刷新中..." : "刷新"}
                  </button>
                </div>
              </div>

              <div className="mt-3">
                {isLoadingPluginUsage && <div className="text-xs text-gray-500">加载中...</div>}
                {!isLoadingPluginUsage && pluginUsageError && (
                  <div className="text-xs text-red-500">{pluginUsageError}</div>
                )}
                {!isLoadingPluginUsage && !pluginUsageError && pluginUsage.length === 0 && (
                  <div className="text-xs text-gray-500">
                    暂无插件使用数据，尝试执行一个插件后再点击右上角刷新
                  </div>
                )}
                {!isLoadingPluginUsage && pluginUsage.length > 0 && (
                  <div className="space-y-3">
                    {(() => {
                      const maxCount = Math.max(...pluginUsage.map((p) => p.openCount), 1);
                      const barColors = [
                        "bg-blue-500",
                        "bg-green-500",
                        "bg-indigo-500",
                        "bg-amber-500",
                        "bg-purple-500",
                        "bg-rose-500",
                      ];
                      return pluginUsage.slice(0, 20).map((item, idx) => {
                        const displayName = item.name || pluginNameMap.get(item.pluginId) || item.pluginId;
                        const widthPercent = Math.max(6, Math.round((item.openCount / maxCount) * 100));
                        const colorClass = barColors[idx % barColors.length];
                        return (
                          <div key={item.pluginId} className="space-y-1">
                            <div className="flex items-center justify-between text-xs text-gray-600">
                              <div className="truncate pr-2 font-medium text-gray-900">{displayName}</div>
                              <div className="flex items-center gap-2">
                                <span className="text-gray-500">{item.openCount.toLocaleString()}</span>
                                <span className="text-[11px] text-gray-400">累计次数</span>
                              </div>
                            </div>
                            <div className="w-full h-2 rounded-full bg-gray-100 overflow-hidden">
                              <div
                                className={`h-2 rounded-full ${colorClass} transition-all`}
                                style={{ width: `${widthPercent}%` }}
                                aria-label={`${displayName} 使用 ${item.openCount} 次`}
                              />
                            </div>
                            <div className="text-[11px] text-gray-400">
                              最近使用 {formatTimestamp(item.lastOpened)}
                            </div>
                          </div>
                        );
                      });
                    })()}
                    {pluginUsage.length > 20 && (
                      <div className="text-[11px] text-gray-400">已显示前 20 个插件</div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 rounded-xl border border-dashed border-gray-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-gray-900">功能规划</div>
                  <div className="text-sm text-gray-500">正在设计统计能力，后续版本陆续上线</div>
                </div>
                <button
                  type="button"
                  disabled
                  className="px-3 py-2 text-xs rounded-lg bg-gray-100 text-gray-500 border border-gray-200 cursor-not-allowed"
                >
                  敬请期待
                </button>
              </div>
              <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-2">
                {roadmap.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-2 p-3 rounded-lg bg-gray-50 text-sm text-gray-700 border border-gray-100"
                  >
                    <span className="mt-1 w-2 h-2 rounded-full bg-green-500" />
                    <span>{item}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      }
      case "settings":
        if (isLoadingSettings) {
          return (
            <div className="flex items-center justify-center py-12">
              <div className="text-gray-600">加载中...</div>
            </div>
          );
        }

        const settingsMenuItems = [
          { id: "system" as SettingsPage, label: "系统设置", icon: "⚙️" },
          { id: "launcher" as SettingsPage, label: "启动器设置", icon: "🚀" },
          { id: "ollama" as SettingsPage, label: "Ollama 配置", icon: "🤖" },
        ];

        return (
          <div className="flex-1 flex overflow-hidden">
            {/* 设置子导航 */}
            <div className="w-48 border-r border-gray-200 bg-white flex-shrink-0 flex flex-col">
              <nav className="p-4 flex-1 overflow-y-auto">
                <ul className="space-y-1">
                  {settingsMenuItems.map((item) => (
                    <li key={item.id}>
                      <button
                        onClick={() => setActiveSettingsPage(item.id)}
                        className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-left transition-colors ${
                          activeSettingsPage === item.id
                            ? "bg-blue-50 text-blue-700 font-medium"
                            : "text-gray-700 hover:bg-gray-50"
                        }`}
                      >
                        <span className="text-lg">{item.icon}</span>
                        <span className="text-sm">{item.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            </div>

            {/* 设置内容区域 */}
            <div className="flex-1 overflow-y-auto bg-gray-50">
              <div className="p-6 max-w-4xl">
                {saveMessage && (
                  <div
                    className={`mb-4 text-sm px-3 py-2 rounded-md inline-flex items-center gap-2 ${
                      saveMessage === "设置已保存"
                        ? "bg-green-50 text-green-700 border border-green-200"
                        : saveMessage === "正在保存..."
                          ? "bg-blue-50 text-blue-700 border border-blue-200"
                          : "bg-red-50 text-red-700 border border-red-200"
                    }`}
                  >
                    {(isSaving || saveMessage === "正在保存...") && (
                      <span className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
                    )}
                    <span>{saveMessage}</span>
                  </div>
                )}
                {activeSettingsPage === "ollama" && (
                  <OllamaSettingsPage
                    settings={settings}
                    onSettingsChange={setSettings}
                    isTesting={isTesting}
                    testResult={testResult}
                    onTestConnection={testConnection}
                    isListingModels={isListingModels}
                    availableModels={availableModels}
                    onListModels={listModels}
                  />
                )}
                {activeSettingsPage === "system" && (
                  <SystemSettingsPage
                    settings={settings}
                    onSettingsChange={setSettings}
                    onOpenHotkeySettings={handleOpenHotkeySettings}
                  />
                )}
                {activeSettingsPage === "launcher" && (
                  <LauncherSettingsPage
                    settings={settings}
                    onSettingsChange={setSettings}
                  />
                )}
              </div>
            </div>
          </div>
        );
      case "about":
        return (
          <div className="flex-1 overflow-y-auto bg-gray-50">
            <div className="p-6 max-w-4xl mx-auto">
              <AboutSettingsPage />
            </div>
          </div>
        );
      case "browser_rules":
        if (isLoadingSettings) {
          return (
            <div className="flex items-center justify-center py-12">
              <div className="text-gray-600">加载中...</div>
            </div>
          );
        }
        return (
          <div className="flex-1 overflow-y-auto bg-gray-50">
            <div className="p-6 max-w-4xl mx-auto">
              <BrowserRulesSettingsPage
                settings={settings}
                onSettingsChange={setSettings}
              />
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <>
      <div className="flex-1 flex overflow-hidden">
        {/* Sidebar */}
        <div className="w-48 border-r border-gray-200 bg-white flex-shrink-0 flex flex-col">
          <nav className="flex-1 p-2">
            {menuItems.map((item) => (
              <button
                key={item.id}
                onClick={() => {
                  setActiveCategory(item.id);
                  setSearchQuery(""); // 切换分类时清空搜索
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors mb-1 ${
                  activeCategory === item.id
                    ? "bg-green-50 text-green-700 font-medium"
                    : "text-gray-700 hover:bg-gray-50"
                }`}
              >
                <span className={activeCategory === item.id ? "text-green-600" : "text-gray-500"}>
                  {item.icon}
                </span>
                <span>{item.name}</span>
              </button>
            ))}
          </nav>
        </div>

        {/* Content Area */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Search Bar - 仅在插件分类显示 */}
          {activeCategory === "plugins" && (
            <div className="p-5 border-b border-gray-200 bg-gradient-to-r from-white to-gray-50 flex-shrink-0">
              <div className="relative max-w-2xl mx-auto">
                <div className="relative">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索插件..."
                    className="w-full px-5 py-3 pl-12 pr-4 border border-gray-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-400 focus:border-green-400 bg-white shadow-sm hover:shadow-md transition-all duration-200 text-gray-900 placeholder-gray-400"
                  />
                  <svg
                    className="absolute left-4 top-3.5 w-5 h-5 text-gray-400 pointer-events-none"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                    />
                  </svg>
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery("")}
                      className="absolute right-3 top-3.5 w-5 h-5 text-gray-400 hover:text-gray-600 transition-colors"
                    >
                      <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Scrollable Content - 设置和关于页面占据整个区域，其他页面有 padding */}
          {activeCategory === "settings" || activeCategory === "about" || activeCategory === "browser_rules" ? (
            renderContent()
          ) : (
            <div className="flex-1 overflow-y-auto p-4">
              <div className="max-w-4xl mx-auto">{renderContent()}</div>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        isOpen={!!restoreConfirmPath}
        title="确认还原"
        message="将用此备份覆盖当前数据库，操作不可撤销。"
        detail={restoreConfirmPath || undefined}
        confirmText="确认还原"
        onConfirm={handleConfirmRestore}
        onCancel={handleCancelRestore}
      />

      <ConfirmDialog
        isOpen={!!deleteBackupConfirmPath}
        title="确认删除备份"
        message="删除后无法恢复此备份文件，确定继续吗？"
        detail={deleteBackupConfirmPath || undefined}
        confirmText="确认删除"
        onConfirm={handleConfirmDeleteBackup}
        onCancel={handleCancelDeleteBackup}
      />

      <ConfirmDialog
        isOpen={isRescanConfirmOpen}
        title="重新扫描应用"
        message="重新扫描应用将清除当前的应用索引缓存，并重新扫描系统开始菜单中的所有应用。这个过程可能需要几秒钟时间。"
        confirmText="确认扫描"
        cancelText="取消"
        onConfirm={handleConfirmRescan}
        onCancel={handleCancelRescan}
        variant="warning"
      />

      <AppIndexList
        isOpen={isAppIndexModalOpen}
        onClose={handleCloseAppIndexModal}
        appHotkeys={appHotkeys}
        onHotkeysChange={setAppHotkeys}
        initialSearchQuery={openAppIndexWithSearch}
        onInitialSearchConsumed={onOpenAppIndexSearchConsumed}
      />
    </>
  );
}

