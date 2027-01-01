use crate::db;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct OpenHistoryItem {
    pub key: String,        // path or id that uniquely identifies the item
    pub last_opened: u64,   // Unix timestamp
    pub name: Option<String>, // Display name or remark (备注存储在 name 字段中)
    pub use_count: u64,     // Number of times this item was used
    pub is_folder: Option<bool>, // Whether this is a folder (for file paths)
}

static OPEN_HISTORY: LazyLock<Arc<Mutex<HashMap<String, OpenHistoryItem>>>> =
    LazyLock::new(|| Arc::new(Mutex::new(HashMap::new())));

pub fn get_history_file_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("open_history.json")
}

pub fn lock_history() -> Result<std::sync::MutexGuard<'static, HashMap<String, OpenHistoryItem>>, String> {
    OPEN_HISTORY
        .lock()
        .map_err(|e| format!("Failed to lock open history: {}", e))
}

// Migrate database schema to add new columns if they don't exist
fn migrate_schema(conn: &mut rusqlite::Connection) -> Result<(), String> {
    // Check if new columns exist by trying to select them
    let has_name = conn
        .prepare("SELECT name FROM open_history LIMIT 1")
        .is_ok();
    
    if !has_name {
        // Add new columns
        conn.execute("ALTER TABLE open_history ADD COLUMN name TEXT", [])
            .map_err(|e| format!("Failed to add name column: {}", e))?;
        conn.execute("ALTER TABLE open_history ADD COLUMN use_count INTEGER DEFAULT 1", [])
            .map_err(|e| format!("Failed to add use_count column: {}", e))?;
        conn.execute("ALTER TABLE open_history ADD COLUMN is_folder INTEGER", [])
            .map_err(|e| format!("Failed to add is_folder column: {}", e))?;
    }
    
    Ok(())
}

// Load history into an already-locked state (no additional locking)
pub fn load_history_into(
    state: &mut HashMap<String, OpenHistoryItem>,
    app_data_dir: &Path,
) -> Result<(), String> {
    let mut conn = db::get_connection(app_data_dir)?;
    maybe_migrate_from_json(&mut conn, app_data_dir)?;
    migrate_schema(&mut conn)?;

    // Try to select with new columns, fallback to old schema if columns don't exist
    let mut stmt = match conn.prepare("SELECT key, last_opened, name, use_count, is_folder FROM open_history") {
        Ok(stmt) => stmt,
        Err(_) => {
            // Fallback to old schema
            let mut stmt = conn
                .prepare("SELECT key, last_opened FROM open_history")
                .map_err(|e| format!("Failed to prepare open_history query: {}", e))?;
            
            let rows = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        OpenHistoryItem {
                            key: row.get(0)?,
                            last_opened: row.get::<_, i64>(1)? as u64,
                            name: None,
                            use_count: 1,
                            is_folder: None,
                        },
                    ))
                })
                .map_err(|e| format!("Failed to iterate open_history rows: {}", e))?;

            state.clear();
            for row in rows {
                let (k, v) = row.map_err(|e| format!("Failed to read open_history row: {}", e))?;
                state.insert(k, v);
            }
            return Ok(());
        }
    };

    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                OpenHistoryItem {
                    key: row.get(0)?,
                    last_opened: row.get::<_, i64>(1)? as u64,
                    name: row.get::<_, Option<String>>(2)?,
                    use_count: row.get::<_, i64>(3).unwrap_or(1) as u64,
                    is_folder: row.get::<_, Option<bool>>(4)?,
                },
            ))
        })
        .map_err(|e| format!("Failed to iterate open_history rows: {}", e))?;

    state.clear();
    for row in rows {
        let (k, v) = row.map_err(|e| format!("Failed to read open_history row: {}", e))?;
        state.insert(k, v);
    }

    Ok(())
}

// Legacy function for backward compatibility - but now uses lock_history internally
pub fn load_history(app_data_dir: &Path) -> Result<(), String> {
    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)
}

// Save history from a provided state (no locking)
fn save_history_internal(
    state: &HashMap<String, OpenHistoryItem>,
    app_data_dir: &Path,
) -> Result<(), String> {
    let mut conn = db::get_connection(app_data_dir)?;
    migrate_schema(&mut conn)?;
    let tx = conn
        .transaction()
        .map_err(|e| format!("Failed to start open_history transaction: {}", e))?;

    tx.execute("DELETE FROM open_history", [])
        .map_err(|e| format!("Failed to clear open_history table: {}", e))?;

    for item in state.values() {
        tx.execute(
            "INSERT INTO open_history (key, last_opened, name, use_count, is_folder) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                item.key,
                item.last_opened as i64,
                item.name,
                item.use_count as i64,
                item.is_folder
            ],
        )
        .map_err(|e| format!("Failed to insert open_history row: {}", e))?;
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit open_history: {}", e))?;

    Ok(())
}

// Extract domain from URL for default display name
fn extract_url_domain(url: &str) -> String {
    if let Some(domain_start) = url.find("://") {
        let after_protocol = &url[domain_start + 3..];
        if let Some(slash_pos) = after_protocol.find('/') {
            after_protocol[..slash_pos].to_string()
        } else {
            after_protocol.to_string()
        }
    } else {
        url.to_string()
    }
}

// Add a file path or URL to open_history (similar to file_history::add_file_path)
pub fn add_item(path: String, app_data_dir: &Path) -> Result<(), String> {
    // Normalize path: trim whitespace and remove trailing backslashes/slashes
    let trimmed = path.trim();
    
    // Check if this is a URL (http:// or https://)
    let is_url = trimmed.starts_with("http://") || trimmed.starts_with("https://");
    
    let (normalized_path_str, is_folder, name) = if is_url {
        // Handle URL
        let url = trimmed.to_string();
        let name = extract_url_domain(&url);
        (url, false, Some(name))
    } else {
        // Handle file system path
        let trimmed = trimmed.trim_end_matches(|c| c == '\\' || c == '/');
        
        // Normalize path (convert to absolute if relative)
        let path_buf = PathBuf::from(trimmed);
        let normalized_path = if path_buf.is_absolute() {
            path_buf
        } else {
            std::env::current_dir()
                .map_err(|e| format!("Failed to get current directory: {}", e))?
                .join(&path_buf)
        };

        let normalized_path_str = normalized_path.to_string_lossy().to_string();

        // Check if path exists (file or directory)
        if !Path::new(&normalized_path_str).exists() {
            return Err(format!("Path not found: {}", normalized_path_str));
        }

        // Check if path is a directory
        let is_folder = normalized_path.is_dir();

        // Get name (file name or directory name)
        let name = normalized_path
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| normalized_path.to_string_lossy().to_string());
        
        (normalized_path_str, is_folder, Some(name))
    };

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("Failed to get timestamp: {}", e))?
        .as_secs();

    // 先更新内存缓存（保证后续搜索用到最新数据），再单行 UPSERT 落库
    let mut state = lock_history()?;

    if state.is_empty() {
        load_history_into(&mut state, app_data_dir)?;
    }

    // 内存更新逻辑与原实现完全一致（URL 再次打开时保留用户备注）
    if let Some(item) = state.get_mut(&normalized_path_str) {
        item.last_opened = timestamp;
        item.use_count += 1;
        item.is_folder = Some(is_folder); // Update is_folder in case it changed
        if is_url {
            // URL 再次打开时保留用户备注，不要用域名覆盖
            if item.name.is_none() {
                item.name = name.clone();
            }
        } else if name.is_some() {
            item.name = name.clone();
        }
    } else {
        state.insert(
            normalized_path_str.clone(),
            OpenHistoryItem {
                key: normalized_path_str.clone(),
                last_opened: timestamp,
                name: name.clone(),
                use_count: 1,
                is_folder: Some(is_folder),
            },
        );
    }

    drop(state);

    // 单行 UPSERT：只写受影响的一行，避免原来全表 DELETE + 重 INSERT 的写放大。
    // name 语义与原逻辑一致：URL 已有备注（name 非空）时不覆盖，否则更新为最新值。
    let conn = db::get_connection(app_data_dir)?;
    conn.execute(
        "INSERT INTO open_history (key, last_opened, name, use_count, is_folder)
         VALUES (?1, ?2, ?3, 1, ?4)
         ON CONFLICT(key) DO UPDATE SET
            last_opened = excluded.last_opened,
            use_count = open_history.use_count + 1,
            is_folder = excluded.is_folder,
            name = CASE
                WHEN open_history.name IS NOT NULL AND ?5 = 1 THEN open_history.name
                ELSE excluded.name
            END",
        params![normalized_path_str, timestamp as i64, name, Some(is_folder), is_url],
    )
    .map_err(|e| format!("Failed to upsert open_history item: {}", e))?;

    Ok(())
}

pub fn record_open(key: String, app_data_dir: &Path) -> Result<(), String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("Failed to get timestamp: {}", e))?
        .as_secs();

    let mut state = lock_history()?;
    if state.is_empty() {
        load_history_into(&mut state, app_data_dir).ok();
    }
    
    // Update or create item
    if let Some(item) = state.get_mut(&key) {
        item.last_opened = timestamp;
        item.use_count += 1;
    } else {
        state.insert(key.clone(), OpenHistoryItem {
            key: key.clone(),
            last_opened: timestamp,
            name: None,
            use_count: 1,
            is_folder: None,
        });
    }
    drop(state);

    // 单行 UPSERT：只写受影响的一行，避免全表 DELETE + 重 INSERT 的写放大。
    // 新行 name/is_folder 为 NULL，与原 save 全量重写时写入的值一致。
    let conn = db::get_connection(app_data_dir)?;
    conn.execute(
        "INSERT INTO open_history (key, last_opened, name, use_count, is_folder)
         VALUES (?1, ?2, NULL, 1, NULL)
         ON CONFLICT(key) DO UPDATE SET
            last_opened = excluded.last_opened,
            use_count = open_history.use_count + 1",
        params![key, timestamp as i64],
    )
    .map_err(|e| format!("Failed to upsert open_history item: {}", e))?;

    Ok(())
}

pub fn get_all_history(app_data_dir: &Path) -> Result<HashMap<String, u64>, String> {
    let mut state = lock_history()?;
    if state.is_empty() {
        load_history_into(&mut state, app_data_dir).ok(); // Ignore errors if file doesn't exist
    }
    Ok(state.iter().map(|(k, v)| (k.clone(), v.last_opened)).collect())
}

// Get all history items with full information
pub fn get_all_history_items(app_data_dir: &Path) -> Result<HashMap<String, OpenHistoryItem>, String> {
    let mut state = lock_history()?;
    if state.is_empty() {
        load_history_into(&mut state, app_data_dir).ok(); // Ignore errors if file doesn't exist
    }
    Ok(state.clone())
}

pub fn delete_open_history(key: String, app_data_dir: &Path) -> Result<(), String> {
    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)?;

    // If item doesn't exist, consider deletion successful (idempotent operation)
    if state.remove(&key).is_none() {
        // Item doesn't exist, but deletion is idempotent, so return success
        return Ok(());
    }

    // Clone the state for saving (we need to release the lock first)
    let state_clone = state.clone();
    drop(state); // Release lock before calling save_history_internal

    // Save to disk (save_history_internal doesn't lock)
    save_history_internal(&state_clone, app_data_dir)?;

    Ok(())
}

/// 批量删除 open_history 中的 key（一次加锁、一次落盘）。返回实际删掉的 key。
pub fn delete_open_history_keys(keys: &[String], app_data_dir: &Path) -> Result<Vec<String>, String> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }

    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)?;

    let mut removed = Vec::new();
    for key in keys {
        if state.remove(key).is_some() {
            removed.push(key.clone());
        }
    }

    if removed.is_empty() {
        return Ok(removed);
    }

    let state_clone = state.clone();
    drop(state);
    save_history_internal(&state_clone, app_data_dir)?;
    Ok(removed)
}

fn maybe_migrate_from_json(
    conn: &mut rusqlite::Connection,
    app_data_dir: &Path,
) -> Result<(), String> {
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM open_history", [], |row| row.get(0))
        .map_err(|e| format!("Failed to count open_history rows: {}", e))?;

    if count == 0 {
        let json_path = get_history_file_path(app_data_dir);
        if json_path.exists() {
            if let Ok(content) = fs::read_to_string(&json_path) {
                // Try to parse as new format first
                if let Ok(history) = serde_json::from_str::<HashMap<String, OpenHistoryItem>>(&content) {
                    let _ = save_history_internal(&history, app_data_dir);
                } else if let Ok(history) = serde_json::from_str::<HashMap<String, u64>>(&content) {
                    // Fallback to old format
                    let migrated: HashMap<String, OpenHistoryItem> = history
                        .iter()
                        .map(|(k, v)| {
                            (k.clone(), OpenHistoryItem {
                                key: k.clone(),
                                last_opened: *v,
                                name: None,
                                use_count: 1,
                                is_folder: None,
                            })
                        })
                        .collect();
                    let _ = save_history_internal(&migrated, app_data_dir);
                }
            }
        }
    }

    Ok(())
}

// Convert Chinese characters to pinyin (full pinyin)
#[cfg(target_os = "windows")]
fn to_pinyin(text: &str) -> String {
    #[cfg(target_os = "windows")]
    use pinyin::ToPinyin;
    text.to_pinyin()
        .filter_map(|p| p.map(|p| p.plain()))
        .collect::<Vec<_>>()
        .join("")
}

// Convert Chinese characters to pinyin initials (first letter of each pinyin)
#[cfg(target_os = "windows")]
fn to_pinyin_initials(text: &str) -> String {
    #[cfg(target_os = "windows")]
    use pinyin::ToPinyin;
    text.to_pinyin()
        .filter_map(|p| p.map(|p| p.plain().chars().next()))
        .flatten()
        .collect::<String>()
}

// Check if text contains Chinese characters
#[cfg(target_os = "windows")]
fn contains_chinese(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(c as u32,
            0x4E00..=0x9FFF |  // CJK Unified Ideographs
            0x3400..=0x4DBF |  // CJK Extension A
            0x20000..=0x2A6DF | // CJK Extension B
            0x2A700..=0x2B73F | // CJK Extension C
            0x2B740..=0x2B81F | // CJK Extension D
            0xF900..=0xFAFF |  // CJK Compatibility Ideographs
            0x2F800..=0x2FA1F   // CJK Compatibility Ideographs Supplement
        )
    })
}

// Search within already-locked history (no additional locking)
pub fn search_in_history(
    state: &HashMap<String, OpenHistoryItem>,
    query: &str,
) -> Vec<OpenHistoryItem> {
    if query.is_empty() {
        // Return all items sorted by last_opened (most recent first)
        let mut items: Vec<OpenHistoryItem> = state.values().cloned().collect();
        items.sort_by(|a, b| b.last_opened.cmp(&a.last_opened));
        return items;
    }

    let query_lower = query.to_lowercase();
    #[cfg(target_os = "windows")]
    let query_is_pinyin = !contains_chinese(&query_lower);

    let mut results: Vec<(OpenHistoryItem, i32)> = state
        .values()
        .filter_map(|item| {
            let name = item.name.as_ref().map(|n| n.to_lowercase()).unwrap_or_default();
            let key_lower = item.key.to_lowercase();

            let mut score = 0;

            // Direct text match (highest priority)
            if !name.is_empty() {
                if name == query_lower {
                    score += 1000;
                } else if name.starts_with(&query_lower) {
                    score += 500;
                } else if name.contains(&query_lower) {
                    score += 100;
                }
            }

            // Pinyin matching (if query is pinyin, Windows only)
            #[cfg(target_os = "windows")]
            if query_is_pinyin && !name.is_empty() {
                let name_pinyin = to_pinyin(&name).to_lowercase();
                let name_pinyin_initials = to_pinyin_initials(&name).to_lowercase();

                // Full pinyin match
                if name_pinyin == query_lower {
                    score += 800;
                } else if name_pinyin.starts_with(&query_lower) {
                    score += 400;
                } else if name_pinyin.contains(&query_lower) {
                    score += 150;
                }

                // Pinyin initials match
                if name_pinyin_initials == query_lower {
                    score += 600;
                } else if name_pinyin_initials.starts_with(&query_lower) {
                    score += 300;
                } else if name_pinyin_initials.contains(&query_lower) {
                    score += 120;
                }
            }

            // Path match gets lower score
            if key_lower.contains(&query_lower) {
                score += 10;
            }

            if score > 0 {
                // Boost score by use_count and recency
                score += (item.use_count as i32).min(100); // Max 100 bonus points
                Some((item.clone(), score))
            } else {
                None
            }
        })
        .collect();

    // Sort by score (descending)
    results.sort_by(|a, b| b.1.cmp(&a.1));

    results.into_iter().map(|(item, _)| item).collect()
}

// Search helper that ensures data is loaded from SQLite
pub fn search_history(
    query: &str,
    app_data_dir: &Path,
) -> Result<Vec<OpenHistoryItem>, String> {
    let mut state = lock_history()?;
    if state.is_empty() {
        load_history_into(&mut state, app_data_dir)?;
    }
    let results = search_in_history(&state, query);
    Ok(results)
}

// Update item name
pub fn update_item_name(
    key: String,
    new_name: String,
    app_data_dir: &Path,
) -> Result<OpenHistoryItem, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("Failed to get timestamp: {}", e))?
        .as_secs();

    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)?;

    let item = state
        .get_mut(&key)
        .ok_or_else(|| format!("Open history item not found: {}", key))?;

    item.name = Some(new_name);
    item.last_opened = timestamp;

    let item_clone = item.clone();
    let state_clone = state.clone();
    drop(state);

    save_history_internal(&state_clone, app_data_dir)?;

    Ok(item_clone)
}

// Update item remark (stored in name field)
pub fn update_item_remark(
    key: String,
    new_remark: Option<String>,
    app_data_dir: &Path,
) -> Result<OpenHistoryItem, String> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("Failed to get timestamp: {}", e))?
        .as_secs();

    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)?;

    // Check if item exists
    let item_exists = state.contains_key(&key);
    let was_new = !item_exists;

    // If item doesn't exist, create it
    if !item_exists {
        let trimmed = key.trim();
        
        // Check if this is a URL (http:// or https://)
        let is_url = trimmed.starts_with("http://") || trimmed.starts_with("https://");
        
        let (normalized_key, is_folder, default_name) = if is_url {
            // Handle URL - extract domain name as default name
            let url = trimmed.to_string();
            let name = if let Some(domain_start) = url.find("://") {
                let after_protocol = &url[domain_start + 3..];
                if let Some(slash_pos) = after_protocol.find('/') {
                    after_protocol[..slash_pos].to_string()
                } else {
                    after_protocol.to_string()
                }
            } else {
                url.clone()
            };
            (url, false, Some(name))
        } else {
            // Handle file system path - only create if path exists
            let trimmed = trimmed.trim_end_matches(|c| c == '\\' || c == '/');
            let path_buf = PathBuf::from(trimmed);
            let normalized_path = if path_buf.is_absolute() {
                path_buf
            } else {
                std::env::current_dir()
                    .map_err(|e| format!("Failed to get current directory: {}", e))?
                    .join(&path_buf)
            };

            let normalized_path_str = normalized_path.to_string_lossy().to_string();

            // Check if path exists
            if !Path::new(&normalized_path_str).exists() {
                return Err(format!("Path not found: {}", normalized_path_str));
            }

            let is_folder = normalized_path.is_dir();
            let name = normalized_path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| normalized_path.to_string_lossy().to_string());
            
            (normalized_path_str, is_folder, Some(name))
        };

        // Create new item with the remark as name (or use default name if remark is empty)
        let name = new_remark.clone().or(default_name);
        state.insert(
            normalized_key.clone(),
            OpenHistoryItem {
                key: normalized_key.clone(),
                last_opened: timestamp,
                name,
                use_count: 1,
                is_folder: Some(is_folder),
            },
        );
    }

    // Now update the item (it must exist now, either existing or just created)
    let item = state
        .get_mut(&key)
        .ok_or_else(|| format!("Failed to create or find item: {}", key))?;

    // For existing items, always update the name field (even if None to clear the remark)
    // For new items: if new_remark was Some, it's already set; if None, we used default_name
    // So we only need to update name for existing items, or if new_remark is Some for new items
    if !was_new || new_remark.is_some() {
        // For existing items: always update (even if None to clear)
        // For new items: only update if remark was provided (otherwise keep default_name)
        item.name = new_remark.clone();
    }
    item.last_opened = timestamp;

    let item_clone = item.clone();
    let state_clone = state.clone();
    drop(state);

    save_history_internal(&state_clone, app_data_dir)?;

    Ok(item_clone)
}

// Delete by time range (inclusive), returns number of deleted items
pub fn delete_by_range(
    start_ts: Option<u64>,
    end_ts: Option<u64>,
    app_data_dir: &Path,
) -> Result<usize, String> {
    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)?;

    let before = state.len();
    state.retain(|_, item| {
        let ts = item.last_opened;
        if let Some(s) = start_ts {
            if ts < s {
                return true; // Keep, before range
            }
        }
        if let Some(e) = end_ts {
            if ts > e {
                return true; // Keep, after range
            }
        }
        // In range, delete
        false
    });
    let removed = before.saturating_sub(state.len());

    let state_clone = state.clone();
    drop(state);
    save_history_internal(&state_clone, app_data_dir)?;
    Ok(removed)
}

// Purge history older than specified days, returns number of deleted items
pub fn purge_history_older_than(days: u64, app_data_dir: &Path) -> Result<usize, String> {
    let mut state = lock_history()?;
    load_history_into(&mut state, app_data_dir)?;

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("Failed to get timestamp: {}", e))?
        .as_secs();
    let cutoff = now.saturating_sub(days.saturating_mul(86_400));

    let before = state.len();
    state.retain(|_, item| item.last_opened >= cutoff);
    let removed = before.saturating_sub(state.len());

    let state_clone = state.clone();
    drop(state);
    save_history_internal(&state_clone, app_data_dir)?;
    Ok(removed)
}

// Get history count (with timeout protection)
pub fn get_history_count(app_data_dir: &Path) -> Result<usize, String> {
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;
    
    let (tx, rx) = mpsc::channel();
    let app_data_dir_owned = app_data_dir.to_path_buf();
    
    thread::spawn(move || {
        let result = (|| -> Result<usize, String> {
            let db_path = db::get_db_path(&app_data_dir_owned);
            let count: i64 = if db_path.exists() {
                // 只读直查；失败时回退到共享连接（会顺带初始化/迁移）
                let readonly = db::get_readonly_connection(&app_data_dir_owned);
                match readonly {
                    Ok(conn) => conn
                        .query_row("SELECT COUNT(*) FROM open_history", [], |row| row.get(0))
                        .map_err(|e| format!("Failed to count open history: {}", e)),
                    Err(_) => {
                        let conn = db::get_connection(&app_data_dir_owned)?;
                        conn.query_row("SELECT COUNT(*) FROM open_history", [], |row| row.get(0))
                            .map_err(|e| format!("Failed to count open history: {}", e))
                    }
                }?
            } else {
                let conn = db::get_connection(&app_data_dir_owned)?;
                conn.query_row("SELECT COUNT(*) FROM open_history", [], |row| row.get(0))
                    .map_err(|e| format!("Failed to count open history: {}", e))?
            };
            Ok(count as usize)
        })();
        let _ = tx.send(result);
    });
    
    match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            Err("Database query timeout (possible lock or slow query)".to_string())
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            Err("Database query thread disconnected".to_string())
        }
    }
}

// Check if path exists in history
pub fn check_path_exists(key: &str, app_data_dir: &Path) -> Result<Option<OpenHistoryItem>, String> {
    let mut state = lock_history()?;
    // 仅在缓存为空时从 SQLite 加载（与 search_history 一致），
    // 避免每次按键都全量重读表并长时间持有全局锁
    if state.is_empty() {
        load_history_into(&mut state, app_data_dir).ok();
    }

    Ok(state.get(key).cloned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 生成唯一的临时目录
    fn test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "refast-ophist-test-{}-{}-{}",
            name,
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// OPEN_HISTORY 内存缓存是进程级单例，测试串行 + 前后清空


    fn clear_state() {
        lock_history().unwrap().clear();
    }

    /// 回归：首次 add_item 写入，再次 add 计数递增（UPSERT 语义）
    #[test]
    fn add_item_upsert_increments_count() {
        let _serial = crate::db::test_global_serial_lock();
        let dir = test_dir("upsert");
        clear_state();

        let target = dir.join("goexcel.exe");
        std::fs::write(&target, b"x").unwrap();
        let key = target.to_string_lossy().to_string();

        add_item(key.clone(), &dir).expect("首次写入应成功");
        add_item(key.clone(), &dir).expect("重复写入应成功");

        let state = lock_history().unwrap();
        let item = state.get(&key).expect("应存在");
        assert_eq!(item.use_count, 2, "两次打开计数应为 2");
        drop(state);
        clear_state();
    }

    /// 核心业务回归：URL 再次打开时保留用户备注（name 不被域名覆盖）
    #[test]
    fn url_reopen_preserves_remark() {
        let _serial = crate::db::test_global_serial_lock();
        let dir = test_dir("url_remark");
        clear_state();

        add_item("https://example.com".to_string(), &dir).unwrap();

        // 模拟用户设置备注（直接改内存缓存里的 name）
        {
            let mut state = lock_history().unwrap();
            if let Some(item) = state.get_mut("https://example.com") {
                item.name = Some("custom remark".to_string());
            }
        }

        // 再次打开
        add_item("https://example.com".to_string(), &dir).unwrap();

        let state = lock_history().unwrap();
        let item = state.get("https://example.com").unwrap();
        assert_eq!(
            item.name.as_deref(),
            Some("custom remark"),
            "URL 再次打开时备注必须保留"
        );
        drop(state);
        clear_state();
    }

    /// 回归：不存在的路径 add_item 应报错（不写入垃圾记录）
    #[test]
    fn add_item_rejects_nonexistent_path() {
        let _serial = crate::db::test_global_serial_lock();
        let dir = test_dir("nonexistent");
        clear_state();

        let result = add_item(r"C:\definitely\not\exist\here.dll".to_string(), &dir);
        assert!(result.is_err(), "不存在的路径应返回 Err");
        assert!(lock_history().unwrap().is_empty(), "不应写入任何记录");
        clear_state();
    }

    /// 并发回归（第三次挂死场景）：多线程同时 add_item，全部成功且计数正确
    #[test]
    fn concurrent_add_item_no_deadlock() {
        let _serial = crate::db::test_global_serial_lock();
        let dir = test_dir("concurrent");
        clear_state();

        let target = dir.join("target.txt");
        std::fs::write(&target, b"x").unwrap();
        let target_str = target.to_string_lossy().to_string();

        let dir = std::sync::Arc::new(dir);
        let key = std::sync::Arc::new(target_str.clone());
        let mut handles = Vec::new();
        for _ in 0..6 {
            let dir = dir.clone();
            let key = key.clone();
            handles.push(std::thread::spawn(move || {
                add_item((*key).clone(), &dir)
                    .expect("并发 add_item 应成功（DB 锁超时机制下最坏是可重试失败）");
            }));
        }
        for h in handles {
            h.join().expect("工作线程不应 panic");
        }

        let state = lock_history().unwrap();
        let item = state.get(&target_str).expect("应存在");
        assert_eq!(item.use_count, 6, "6 次并发打开计数应为 6");
        drop(state);
        clear_state();
    }
}



