// Package store：数据访问抽象。
// H1（v0.6.0）：引入 Store 接口，支持 PostgreSQL（pgxpool）与 SQLite（modernc 纯 Go 驱动）
// 双后端——自托管单机场景用 SQLite 零依赖起步，多用户/大规模可切 PostgreSQL。
//
// 设计约定：
//   - 接口只暴露 api/sync 层实际用到的方法（从现有 SQL 调用点归纳）
//   - 错误语义：记录不存在统一返回 ErrNoRows（两后端各自映射）
//   - 唯一约束冲突统一返回 ErrEmailExists（注册场景）
package store

import (
	"context"
	"errors"
	"time"
)

var (
	ErrNoRows      = errors.New("store: no rows")
	ErrEmailExists = errors.New("store: email already exists")
)

// User 账号行。
type User struct {
	ID           int64
	Email        string
	PasswordHash string
}

// Vault 库行。
type Vault struct {
	ID        int64
	UserID    int64
	Name      string
	CreatedAt time.Time
}

// Change 同步变更流行。
type Change struct {
	ID        int64
	VaultID   int64
	DeviceID  string
	ClientID  string
	Path      string
	Op        string
	BlobHash  *string
	Version   int64
	BaseVer   int64
	CreatedAt time.Time
}

// Head 某路径的当前版本指针。
type Head struct {
	VaultID  int64
	Path     string
	Version  int64
	BlobHash *string
	Deleted  bool
}

// Blob 内容寻址存储行。
type Blob struct {
	Hash      string
	UserID    int64
	Size      int
	CreatedAt time.Time
}

// Version 某路径历史上的一个版本（文件历史面板用）。
//
// 服务端从第一天起就把每次 push 都追加进 changes、blob 一个都不删——
// 每一版的内容其实一直都在库里，只是此前没有任何一条路能把它拿回来
// （用户：「被误修改的可真就无法找回了」）。这个类型就是把那条路修出来。
type Version struct {
	Version   int64
	Op        string
	BlobHash  *string
	Size      int64
	DeviceID  string
	CreatedAt time.Time
}

// DeletedFile 当前处于已删除状态的路径，附带删除前最后一版的内容指针。
//
// 回收站只在**删除的那台设备**上有；别的设备 pull 到 delete 后是直接把本地文件
// 删掉的，那边的回收站里什么都没有。云端这份墓碑清单才是全端共同的"可恢复"来源。
type DeletedFile struct {
	Path      string
	Version   int64
	BlobHash  *string
	Size      int64
	DeletedAt time.Time
}

// Store 全部数据访问。
type Store interface {
	// Close 关闭底层连接。
	Close()

	// ---------- users ----------
	CreateUser(ctx context.Context, email, passwordHash string) (int64, error)
	GetUserByEmail(ctx context.Context, email string) (*User, error)
	UpdatePasswordHash(ctx context.Context, userID int64, hash string) error

	// ---------- refresh tokens ----------
	CreateRefreshToken(ctx context.Context, token string, userID int64, expiresAt time.Time) error
	GetRefreshTokenUser(ctx context.Context, token string) (int64, error) // 过期视为不存在
	// RetireRefreshToken 轮换后旧 token 不立即删除，有效期截短到 until（已经更短的不动）
	RetireRefreshToken(ctx context.Context, token string, until time.Time) error

	// ---------- devices ----------
	CreateDevice(ctx context.Context, id string, userID int64) error

	// ---------- vaults ----------
	ListVaults(ctx context.Context, userID int64) ([]Vault, error)
	CreateVault(ctx context.Context, userID int64, name string) (int64, error)
	// VaultOwnedBy 属主校验；**已删除的库一律 false**（同步会拿到 403，客户端据此停手）。
	VaultOwnedBy(ctx context.Context, vaultID, userID int64) (bool, error)
	// ---------- 库管理（v0.11.25） ----------
	// DeleteVault 软删除：打 deleted_at，heads / changes / blobs 原样留着（能撤销、能审计）。
	// 之后 ListVaults 不再列它、VaultOwnedBy 为 false。
	DeleteVault(ctx context.Context, vaultID, userID int64) error
	// ListDeletedVaultIDs 该用户已删除的库 id。客户端用它区分"服务端不认这个库"的两种含义：
	// 被别的设备删掉了（要跟着放手） vs 服务端换了 / 重置了（要重新接入）。
	ListDeletedVaultIDs(ctx context.Context, userID int64) ([]int64, error)
	// RenameVault 改名（库名跟着文件夹名走，v0.11.25）。
	RenameVault(ctx context.Context, vaultID, userID int64, name string) error

	// ---------- blobs ----------
	PutBlob(ctx context.Context, hash string, userID int64, content []byte) error // 幂等
	GetBlob(ctx context.Context, hash string, userID int64) ([]byte, error)
	BlobExists(ctx context.Context, hash string, userID int64) (bool, error)

	// ---------- 用户管理 (v0.7.0 H8) ----------
	ListUsers(ctx context.Context) ([]User, error)
	// DeleteUser cascades: vaults/changes/heads/blobs/devices/tokens/account
	DeleteUser(ctx context.Context, userID int64) error
	// UserBlobBytes: total blob bytes owned by user
	UserBlobBytes(ctx context.Context, userID int64) (int64, error)

	// ---------- MCP 长期令牌（P3 Agent 融合） ----------
	// access token 只有 15 分钟，MCP 客户端没有刷新逻辑；机器访问需要一张
	// 可撤销的长期票。令牌只存 sha256，明文只在创建时回显一次。
	CreateMCPToken(ctx context.Context, hash string, userID int64, name string) error
	// GetMCPTokenUser 按哈希查所属用户，并顺手记一次使用时间；不存在返回 ErrNoRows。
	GetMCPTokenUser(ctx context.Context, hash string) (int64, error)
	ListMCPTokens(ctx context.Context, userID int64) ([]MCPToken, error)
	DeleteMCPToken(ctx context.Context, userID int64, id int64) error

	// ---------- 笔记读取（MCP 工具用） ----------
	// ListHeads 列出某库当前存活的全部路径（不含已删除）。
	ListHeads(ctx context.Context, vaultID int64) ([]Head, error)

	// ---------- 同步（heads + changes） ----------
	// BeginTx 开启事务；返回的 Tx 传给 Sync 方法族。
	BeginTx(ctx context.Context) (Tx, error)
	// HasContent 用于识别丢失账本后遗留在本地的旧文件，不受历史面板页数限制。
	HasContent(ctx context.Context, vaultID int64, path, hash string) (bool, error)
	// Pull 按游标增量拉取。latest 只返回当前版本，包含删除标记。
	Pull(ctx context.Context, vaultID, cursor int64, limit int, latest bool) ([]Change, int64, error)

	// ---------- 文件历史（v0.11.24） ----------
	// History 某路径的历史版本，新的在前，最多 limit 条。
	History(ctx context.Context, vaultID int64, path string, limit int) ([]Version, error)
	// DeletedFiles 某库当前已删除的路径（最近删的在前）。
	DeletedFiles(ctx context.Context, vaultID int64) ([]DeletedFile, error)
}

// mcpPrefix 取哈希前 8 位做人眼可辨的标识。**不能存明文前缀**——
// 令牌明文的任何一段都不该落库，否则「只存哈希」这件事就白做了。
func mcpPrefix(hash string) string {
	if len(hash) <= 8 {
		return hash
	}
	return hash[:8]
}

// MCPToken 一张长期令牌的元信息。**明文不落库**，列表里只给前缀便于辨认。
type MCPToken struct {
	ID         int64
	Name       string
	Prefix     string
	CreatedAt  time.Time
	LastUsedAt *time.Time
}

// Tx 事务内操作（push 路径需要原子性）。
type Tx interface {
	// HeadForUpdate 读取路径当前版本指针（不存在返回 ErrNoRows）。
	HeadForUpdate(ctx context.Context, vaultID int64, path string) (*Head, error)
	// ChangeExists 幂等检查：同 (device, clientChangeID) 是否已提交。
	ChangeExists(ctx context.Context, deviceID, clientChangeID string) (bool, error)
	// CurrentVersion 读取当前版本号与 blob（不存在返回 version=0）。
	CurrentVersion(ctx context.Context, vaultID int64, path string) (version int64, blobHash *string, err error)
	// BlobExists 事务内检查 blob 是否已上传（upsert 前置校验）。
	BlobExists(ctx context.Context, hash string, userID int64) (bool, error)
	// UpsertHead 写入新版本指针。
	UpsertHead(ctx context.Context, h Head) error
	// AppendChange 追加变更流，返回自增 id。
	AppendChange(ctx context.Context, c *Change) error
	Commit() error
	Rollback() error
}
