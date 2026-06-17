// wapi.go — WAPI CPE 管理页面 HTTPS 客户端
//
// 通过 /cgi-bin 接口管理 WAPI CPE 的 STA 模式:
//   登录 → 扫描 → 连接 → 状态轮询 → 登出
//
// API 文档: doc/wapi-cpe-api.md

package main

import (
	"bytes"
	"crypto/md5"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// ============================================================
// 请求/响应数据结构
// ============================================================

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type loginResponse struct {
	Code         int    `json:"code"`
	Message      string `json:"message"`
	Token        string `json:"token"`
	LoginTimeout int    `json:"login_timeout"`
	UserType     int    `json:"user_type"`
}

// wlanRequest WLAN 操作请求体 (scan / connect / getSsidList / deleteSsid)
type wlanRequest struct {
	XToken string `json:"X-Token,omitempty"`

	// 通用
	Cmd  string `json:"cmd,omitempty"`
	Band string `json:"band,omitempty"`

	// connect 专用
	Mode       string `json:"mode,omitempty"`
	SSID       string `json:"ssid,omitempty"`
	WDS        bool   `json:"wds,omitempty"`
	BindBssid  bool   `json:"bindBssid,omitempty"`
	Address    string `json:"address,omitempty"`
	Encryption string `json:"encryption,omitempty"`
	Key        string `json:"key,omitempty"`
	CertGroup  string `json:"cert_group,omitempty"`
	AsuIP      string `json:"asu_ip,omitempty"`
	Network    string `json:"network,omitempty"`

	// deleteSsid 专用
	Name string `json:"name,omitempty"`
}

type wlanResponse struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

type scanData struct {
	Code     int          `json:"code"`
	SSIDList []ScanResult `json:"ssidList"`
}

// ScanResult 扫描到的 AP 信息
type ScanResult struct {
	Address    string `json:"address"`
	ESSID      string `json:"essid"`
	Chan       string `json:"chan"`
	RSSI       string `json:"rssi"`
	Encryption string `json:"encryption"`
}

// systemInfoRequest system/info 请求
type systemInfoRequest struct {
	XToken string `json:"X-Token"`
	Method string `json:"method"`
}

type systemInfoResponse struct {
	Code    int            `json:"code"`
	Message string         `json:"message"`
	Data    systemInfoData `json:"data"`
}

type systemInfoData struct {
	Code int    `json:"code"`
	Data string `json:"data"` // 嵌套 JSON 字符串
}

// StaStatus STA 连接状态 (从 system/info 的 ssidList[0] 解析)
type StaStatus struct {
	MAC        string `json:"mac"`
	SSID       string `json:"ssid"`
	HWMode     string `json:"hwmode"`
	Mode       string `json:"mode"`
	Frequency  string `json:"frequency"`
	BitRate    string `json:"bit_rate"`
	TxPower    string `json:"tx_power"`
	RSSI       string `json:"rssi"`
	BSSID      string `json:"bssid"`
	Encryption string `json:"encryption"`
}

// systemInfoRaw system/info 嵌套 JSON 的完整结构
type systemInfoRaw struct {
	SSIDList  []StaStatus `json:"ssidList"`
	RadioList []struct {
		Name           string `json:"name"`
		Macaddr        string `json:"macaddr"`
		Band           string `json:"band"`
		Channel        string `json:"channel"`
		CurrentChannel string `json:"current_channel"`
	} `json:"radioList"`
}

// ConnectReq 连接请求参数
type ConnectReq struct {
	SSID       string
	Key        string
	Encryption string
	Band       string
	Address    string // BSSID, 空表示不绑定
}

// ============================================================
// WapiClient
// ============================================================

// WapiClient WAPI CPE 管理页面 HTTPS 客户端
type WapiClient struct {
	baseURL     string
	username    string
	passwordMD5 string
	client      *http.Client
	token       string
	tokenExp    time.Time
	mu          sync.Mutex
	log         *logger
}

// SetTimeout 设置 HTTP 请求超时
func (c *WapiClient) SetTimeout(d time.Duration) {
	c.client.Timeout = d
}

// NewWapiClient 创建 WapiClient, password 为原始密码 (内部计算 MD5)
func NewWapiClient(baseURL, username, password string, l *logger) *WapiClient {
	baseURL = strings.TrimRight(baseURL, "/")
	hash := md5.Sum([]byte("R@k" + password + "WiRe1EsS"))
	return &WapiClient{
		baseURL:     baseURL,
		username:    username,
		passwordMD5: fmt.Sprintf("%x", hash),
		client: &http.Client{
			Timeout: 10 * time.Second,
			Transport: &http.Transport{
				TLSClientConfig: &tls.Config{InsecureSkipVerify: true},
			},
		},
		log: l,
	}
}

// ============================================================
// 认证
// ============================================================

// Login 登录并获取 token
func (c *WapiClient) Login() error {
	c.mu.Lock()
	defer c.mu.Unlock()

	body := loginRequest{
		Username: c.username,
		Password: c.passwordMD5,
	}
	var resp loginResponse
	if err := c.doRequestLocked("/cgi-bin/user?login", body, &resp); err != nil {
		return fmt.Errorf("login: %w", err)
	}
	if resp.Code != 0 {
		return fmt.Errorf("login: %s (code=%d)", resp.Message, resp.Code)
	}

	c.token = resp.Token
	c.tokenExp = time.Now().Add(time.Duration(resp.LoginTimeout) * time.Second)
	c.log.info("WAPI: 登录成功, token=%s..., 有效期=%ds", c.token[:8], resp.LoginTimeout)
	return nil
}

// ensureToken 检查 token 是否快过期, 是则重新登录
// 调用者可不持锁, 本函数内部加锁
func (c *WapiClient) ensureToken() error {
	c.mu.Lock()
	needLogin := time.Until(c.tokenExp) < 30*time.Second
	c.mu.Unlock()

	if needLogin {
		return c.Login()
	}
	return nil
}

// Logout 登出
func (c *WapiClient) Logout() {
	c.mu.Lock()
	defer c.mu.Unlock()

	if c.token == "" {
		return
	}
	body := map[string]string{"X-Token": c.token}
	var resp map[string]interface{}
	if err := c.doRequestLocked("/cgi-bin/user?logout", body, &resp); err != nil {
		c.log.warn("WAPI: 登出失败: %v", err)
	} else {
		c.log.info("WAPI: 登出成功")
	}
	c.token = ""
}

// ============================================================
// WLAN 操作
// ============================================================

// Scan 扫描指定频段的 WiFi 网络
func (c *WapiClient) Scan(band string) ([]ScanResult, error) {
	if err := c.ensureToken(); err != nil {
		return nil, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	req := wlanRequest{
		Cmd:  "scan",
		Band: band,
	}
	c.setToken(&req)

	var resp wlanResponse
	if err := c.doRequestLocked("/cgi-bin/wlan", req, &resp); err != nil {
		return nil, fmt.Errorf("scan: %w", err)
	}
	if resp.Code != 0 {
		return nil, fmt.Errorf("scan: %s (code=%d)", resp.Message, resp.Code)
	}

	var data scanData
	if err := json.Unmarshal(resp.Data, &data); err != nil {
		return nil, fmt.Errorf("scan: parse data: %w", err)
	}
	return data.SSIDList, nil
}

// Connect 连接到指定 WiFi 网络
func (c *WapiClient) Connect(req ConnectReq) error {
	if err := c.ensureToken(); err != nil {
		return err
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	body := wlanRequest{
		Cmd:        "connect",
		Mode:       "sta",
		SSID:       req.SSID,
		WDS:        true,
		Band:       req.Band,
		BindBssid:  req.Address != "",
		Address:    req.Address,
		Encryption: req.Encryption,
		Key:        req.Key,
		CertGroup:  "",
		AsuIP:      "",
		Network:    "lan",
	}
	c.setToken(&body)

	var resp wlanResponse
	if err := c.doRequestLocked("/cgi-bin/wlan", body, &resp); err != nil {
		return fmt.Errorf("connect: %w", err)
	}
	if resp.Code != 0 {
		return fmt.Errorf("connect: %s (code=%d)", resp.Message, resp.Code)
	}
	return nil
}

// GetStatus 获取当前 STA 连接状态
func (c *WapiClient) GetStatus() (*StaStatus, error) {
	if err := c.ensureToken(); err != nil {
		return nil, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	body := systemInfoRequest{
		XToken: c.token,
		Method: "system/info",
	}

	var resp systemInfoResponse
	if err := c.doRequestLocked("/cgi-bin/system", body, &resp); err != nil {
		return nil, fmt.Errorf("getStatus: %w", err)
	}

	// data.data 是嵌套 JSON 字符串, CPE 可能附加垃圾数据, 截取到最后的 }
	innerData := []byte(resp.Data.Data)
	if idx := bytes.LastIndexByte(innerData, '}'); idx > 0 {
		innerData = innerData[:idx+1]
	}
	// 重连期间 CPE 可能返回空 data, 视为"未就绪"而非错误
	if len(innerData) == 0 {
		return nil, fmt.Errorf("getStatus: empty inner data")
	}
	var raw systemInfoRaw
	if err := json.Unmarshal(innerData, &raw); err != nil {
		return nil, fmt.Errorf("getStatus: parse nested json: %w", err)
	}

	if len(raw.SSIDList) == 0 {
		return nil, fmt.Errorf("getStatus: ssidList 为空")
	}
	return &raw.SSIDList[0], nil
}

// WaitConnected 轮询等待连接建立, 验证 SSID 匹配
// expectSSID 为空时不校验 SSID
// timeout 为 0 时使用默认 60 秒
func (c *WapiClient) WaitConnected(expectSSID string, timeout time.Duration) (*StaStatus, error) {
	if timeout == 0 {
		timeout = 90 * time.Second // CPE 切换 SSID 需要较长时间
	}

	origTimeout := c.client.Timeout
	c.SetTimeout(3 * time.Second)
	defer c.SetTimeout(origTimeout)

	// CPE WiFi 重连 + HTTP 启动实测需 10-20s, 等 15s 跳过大部分 dead zone
	time.Sleep(15 * time.Second)

	// 切换后重新登录, 失败时轮询重试
	deadline := time.Now().Add(timeout)
	reLogin := true
	retryBackoff := 5 * time.Second

	for {
		if reLogin {
			c.Logout()
			if err := c.Login(); err != nil {
				c.log.warn("WAPI: relogin failed (backoff=%v): %v", retryBackoff, err)
				if time.Now().After(deadline) {
					return nil, fmt.Errorf("等待连接超时 (%v)", timeout)
				}
				time.Sleep(retryBackoff)
				retryBackoff *= 2
				if retryBackoff > 30*time.Second {
					retryBackoff = 30 * time.Second
				}
				continue
			}
			reLogin = false
		}
		status, err := c.GetStatus()
		if err != nil {
			c.log.warn("WAPI: 查询状态失败: %v", err)
			reLogin = true // getStatus 失败可能是 token 过期, 重登录
		} else if status.Mode == "Client" &&
			status.BSSID != "" && status.BSSID != "00:00:00:00:00:00" &&
			status.SSID != "" {
			if expectSSID == "" || status.SSID == expectSSID {
				return status, nil
			}
			c.log.info("WAPI: 当前 SSID=%s != 目标=%s, 继续等待", status.SSID, expectSSID)
		}

		if time.Now().After(deadline) {
			return nil, fmt.Errorf("等待连接超时 (%v)", timeout)
		}
		time.Sleep(2 * time.Second)
	}
}

// ============================================================
// 内部方法
// ============================================================

// doRequestLocked POST JSON 请求 (调用者必须持有 mu)
func (c *WapiClient) doRequestLocked(path string, body, resp interface{}) error {
	jsonBody, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("marshal: %w", err)
	}

	url := c.baseURL + path
	httpReq, err := http.NewRequest("POST", url, bytes.NewReader(jsonBody))
	if err != nil {
		return fmt.Errorf("new request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")

	httpResp, err := c.client.Do(httpReq)
	if err != nil {
		return fmt.Errorf("http: %w", err)
	}
	defer httpResp.Body.Close()

	respBytes, err := io.ReadAll(httpResp.Body)
	if err != nil {
		return fmt.Errorf("read body: %w", err)
	}

	if httpResp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d: %s", httpResp.StatusCode, string(respBytes))
	}

	if err := json.Unmarshal(respBytes, resp); err != nil {
		// CPE 可能在 JSON 后追加 token 数据, 尝试截取到最后一个 }
		idx := bytes.LastIndexByte(respBytes, '}')
		if idx > 0 {
			if err2 := json.Unmarshal(respBytes[:idx+1], resp); err2 == nil {
				return nil
			}
		}
		return fmt.Errorf("unmarshal: %w (body=%s)", err, string(respBytes))
	}
	return nil
}

// setToken 将当前 token 写入请求体
func (c *WapiClient) setToken(req *wlanRequest) {
	req.XToken = c.token
}
