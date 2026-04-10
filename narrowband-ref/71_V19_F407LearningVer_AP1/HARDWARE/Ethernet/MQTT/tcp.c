#include "tcp.h"
#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h> // 添加可变参数支持

/**
  * @brief    建立TCP socket连接
  * @param    s: Socket编号�?-7�?
  * @param    local_port: 本机端口
  * @param    dest_ip: 目标IP地址
  * @param    dest_port: 目标端口
  * @return   连接结果�?表示失败�?表示成功
  * @note     函数内部会自动处理socket状态和连接建立
  * @date     2025-12-22
 */
uint8_t w5500_tcp_socket_connect(SOCKET s, uint16_t local_port, uint8_t* dest_ip, uint16_t dest_port)
{
    uint8_t sock_status = getSn_SR(s);
    int i;
    
    // 检查socket状态并处理
    switch(sock_status)
    {
        case SOCK_CLOSED:
            // Socket关闭状态，需要重新打开
            socket(s, Sn_MR_TCP, local_port, 0x00);
            printf("Socket %d reopened on port %d\r\n", s, local_port);
            // 等待socket进入INIT状�?
            os_delay_ms(10);
            sock_status = getSn_SR(s);
            if(sock_status != SOCK_INIT)
            {
                printf("Socket %d failed to enter INIT state, status: 0x%02X\r\n", s, sock_status);
                return 0;
            }
            // 继续执行连接逻辑
            // 注意：这里没有break，继续执行SOCK_INIT case
            
        case SOCK_INIT:
            // Socket初始化完成，建立TCP连接
            connect(s, dest_ip, dest_port);
            printf("Socket %d connecting to %d.%d.%d.%d:%d\r\n", s, 
                   dest_ip[0], dest_ip[1], dest_ip[2], dest_ip[3], dest_port);
            
            // 等待连接建立（简单轮询，实际应用中可能需要超时处理）
            //20260407新增：C90兼容，循环变量前置声明
            for(i = 0; i < 50; i++)  // 最多等�?00ms
            {
                os_delay_ms(10);
                sock_status = getSn_SR(s);
                if(sock_status == SOCK_ESTABLISHED)
                    break;
            }
            
            if(sock_status != SOCK_ESTABLISHED)
            {
                printf("Socket %d connection failed, status: 0x%02X\r\n", s, sock_status);
                return 0;
            }
            printf("Socket %d connection established\r\n", s);
            break;
            
        case SOCK_ESTABLISHED:
            // Socket已连接，可以直接发送数�?
            break;
            
        case SOCK_CLOSE_WAIT:
            // Socket等待关闭，先断开连接
            disconnect(s);
            printf("Socket %d disconnected from CLOSE_WAIT state\r\n", s);
            // 重新初始化连�?
            if(socket(s, Sn_MR_TCP, local_port, 0x00) != 1) {
                printf("Failed to reopen socket %d\r\n", s);
                return 0;
            }
            os_delay_ms(10);
            //20260407新增：AP1的W5500 connect()成功返回1，未定义SOCK_OK宏
            if(connect(s, dest_ip, dest_port) != 1) {
                printf("Reconnect failed for socket %d\r\n", s);
                return 0;
            }
            // 等待重新连接建立
            for(i = 0; i < 50; i++) {
                os_delay_ms(10);
                sock_status = getSn_SR(s);
                if(sock_status == SOCK_ESTABLISHED)
                    break;
            }
            if(sock_status != SOCK_ESTABLISHED) {
                printf("Reconnection failed for socket %d, status: 0x%02X\r\n", s, sock_status);
                return 0;
            }
            break;
            
        default:
            printf("Socket %d in unexpected state: 0x%02X\r\n", s, sock_status);
            // 尝试关闭并重新初始化
            close(s);
            os_delay_ms(10);
            if(socket(s, Sn_MR_TCP, local_port, 0x00) != 1) {
                printf("Failed to reinitialize socket %d\r\n", s);
                return 0;
            }
            os_delay_ms(10);
            //20260407新增：AP1的W5500 connect()成功返回1，未定义SOCK_OK宏
            if(connect(s, dest_ip, dest_port) != 1) {
                printf("Connection attempt failed after reset for socket %d\r\n", s);
                return 0;
            }
            // 等待连接建立
            for(i = 0; i < 50; i++) {
                os_delay_ms(10);
                sock_status = getSn_SR(s);
                if(sock_status == SOCK_ESTABLISHED)
                    break;
            }
            if(sock_status != SOCK_ESTABLISHED) {
                printf("Connection failed after reset, status: 0x%02X\r\n", sock_status);
                return 0;
            }
    }
    
    // 再次确认socket状�?
    sock_status = getSn_SR(s);
    if(sock_status != SOCK_ESTABLISHED)
    {
        printf("Socket %d not in ESTABLISHED state, status: 0x%02X\r\n", s, sock_status);
        return 0;
    }
    
    return 1;
}

/**
  * @brief    TCP发送数�?
  * @param    s: Socket编号�?-7�?
  * @param    local_port: 本机端口（TCP模式下用于socket初始化）
  * @param    dest_ip: 目标IP地址
  * @param    dest_port: 目标端口
  * @param    mode: 是否关闭socket�?表示不关闭，1表示关闭
  * @param    data: 要发送的数据指针
  * @param    data_len: 要发送的数据长度
  * @return   发送结果，0表示失败，其他值表示成�?返回发送数据长�?
  * @note     函数内部会自动处理socket状态和连接建立
  * @date   2025-12-22
 */
uint16_t w5500_tcp_senddata(SOCKET s, uint16_t local_port, uint8_t* dest_ip, 
                          uint16_t dest_port, uint8_t mode, const uint8_t* data, uint16_t data_len)
{
    uint16_t send_result = 0;
    int i;
    
    // 建立连接
    if (!w5500_tcp_socket_connect(s, local_port, dest_ip, dest_port)) {
        return 0;
    }

    // printf("DEBUG: sock_is_sending = 0x%04X\n", get_sock_is_sending());

    // // 在tcp.c的w5500_tcp_senddata函数中修�?
    // if (get_sock_is_sending() & (1 << s)) {
    //     uint8_t sn_ir = getSn_IR(s);
    //     printf("WARNING: sock_is_sending flag is set for socket %d, Sn_IR=0x%02X\n", s, sn_ir);
        
    //     if (sn_ir & Sn_IR_SENDOK) {
    //         // 有SENDOK标志，正常清�?
    //         setSn_IR(s, Sn_IR_SENDOK);
    //         clear_sock_is_sending(s);  // 使用新函�?
    //         printf("  Cleared SENDOK flag and sock_is_sending flag\n");
    //     } else {
    //         // 没有SENDOK标志，但sock_is_sending被设�?
    //         // 这可能是状态不一致，强制清除标志
    //         printf("  WARNING: sock_is_sending set but no SENDOK flag! Forcibly clearing...\n");
    //         clear_sock_is_sending(s);  // 使用新函�?
    //         printf("  Forcibly cleared sock_is_sending flag\n");
    //     }
    // }
    
    // 发送数�?
    send_result = send(s, (uint8_t *)data, data_len);
    
    if(send_result == 0)
    {
        // 添加更多调试信息
        uint8_t sn_sr = getSn_SR(s);
        uint8_t sn_ir = getSn_IR(s);
        uint16_t tx_fsr = getSn_TX_FSR(s);
        
        printf("Send failed - Socket %d:\n", s);
        printf("  SR: 0x%02X, IR: 0x%02X\n", sn_sr, sn_ir);
        printf("  TX_FSR: %d\n", tx_fsr);

    }
    else
    {
        printf("Sent %d bytes from socket %d to %d.%d.%d.%d:%d. Data: %.*s\r\n", 
               send_result, s, dest_ip[0], dest_ip[1], dest_ip[2], dest_ip[3], 
               dest_port, data_len, data);

        // 以十六进制格式打印数�?
        for(i = 0; i < data_len; i++) {
            printf("%02X ", data[i]);
        }
        printf("\r\n");
    }
    
    // 根据模式参数决定是否关闭socket
    if (mode == 1)
    {
        disconnect(s);
        close(s);
        printf("Socket %d disconnected after send\r\n", s);
    }
    
    return send_result;
}

/**
  * @brief      TCP发送格式化数据
  * @param      s: Socket编号�?-7�?
  * @param      local_port: 本机端口（TCP模式下用于socket初始化）
  * @param      dest_ip: 目标IP地址
  * @param      dest_port: 目标端口
  * @param      mode: 是否关闭socket�?表示不关闭，1表示关闭
  * @param      format: 要发送的数据格式（支持可变参数）
  * @return     发送结果，0表示失败，其他值表示成�?返回发送数据长�?
  * @note       函数内部会自动处理socket状态和连接建立
  * @date       2025-12-22
 */
uint16_t w5500_tcp_senddata_format(SOCKET s, uint16_t local_port, uint8_t* dest_ip, 
                          uint16_t dest_port, uint8_t mode, const char* format, ...)
{
    uint16_t send_result = 0;
    va_list args;
    char *buffer;  // 使用指针而非固定数组
    uint16_t len = 0;
    uint16_t buf_size = 1460; // W5500最大传输单�?
    int fmt_len;
    
    // 建立连接
    if (!w5500_tcp_socket_connect(s, local_port, dest_ip, dest_port)) {
        return 0;
    }

    // 格式化处理要发送的数据
    // 动态分配内�?
    //20260407新增：AP1工程统一使用标准库堆接口，避免引入第二套内存管理器
    buffer = (char*)malloc(buf_size);
    if(buffer == NULL)
    {
        printf("Memory allocation failed\r\n");
        return 0;
    }
    
    va_start(args, format);
    fmt_len = vsnprintf(buffer, buf_size, format, args);
    va_end(args);
    
    if (fmt_len <= 0 || fmt_len >= (int)buf_size) 
    {
        printf("Format error or message too long (max %d bytes)\r\n", buf_size-1);
        free(buffer); // 释放内存
        return 0;
    }
    len = (uint16_t)fmt_len;
    
    // 发送数�?
    send_result = send(s, (uint8_t *)buffer, len);
    
    if(send_result == 0)
    {
        printf("TCP send failed on socket %d\r\n", s);
    }
    else
    {
        printf("Sent %d bytes from socket %d to %d.%d.%d.%d:%d. Data: %.*s\r\n", 
               send_result, s, dest_ip[0], dest_ip[1], dest_ip[2], dest_ip[3], 
               dest_port, len, buffer);
    }

    // 释放动态分配的内存
    free(buffer);
    
    // 根据模式参数决定是否关闭socket
    if (mode == 1)
    {
        disconnect(s);
        close(s);
        printf("Socket %d disconnected after send\r\n", s);
    }
    
    return send_result;
}

/**
* @brief    TCP接收数据【即将废弃�?
* @param    s: Socket编号�?-7�?
* @param    buffer: 接收数据缓冲区指�?
* @param    buffer_size: 缓冲区大�?
* @return   实际接收到的数据长度�?表示没有数据
* @note     此函数兼容中断接收和轮询接收两种模式
*           1. 首先检查中断缓冲区中是否有数据
*           2. 如果没有，再检查硬件缓冲区
*           3. 调用者应确保socket处于ESTABLISHED状�?
* @date     2025-12-25 (修改�?
*/
uint16_t w5500_tcp_receivedata(SOCKET s, uint8_t* buffer, uint16_t buffer_size)
{
    uint16_t received_len = 0;
    uint8_t sock_status = getSn_SR(s);
    
    // 检查socket状态并处理
    switch(sock_status)
    {
        case SOCK_ESTABLISHED:
            // Socket已连接，可以直接接收数据
            break;
            
        default:
            printf("Socket %d in unexpected state: 0x%02X\r\n", s, sock_status);
            return 0;
    }
    
    //20260407新增：AP1工程未集成w5500_int，统一使用轮询接收
    // 检查Socket接收缓存中是否有数据
    received_len = getSn_RX_RSR(s);
    
    if (received_len > 0)
    {
        // 确保不会超过缓冲区大�?
        if (received_len > buffer_size)
        {
            received_len = buffer_size;
            printf("Warning: Received data truncated to %d bytes\r\n", buffer_size);
        }
        
        // 从Socket接收数据到缓冲区
        recv(s, buffer, received_len);
        
        // 打印接收到的数据（调试用�?
        printf("[POLL] Received %d bytes on socket %d: %.*s\r\n", 
               received_len, s, received_len, buffer);
    }
    
    return received_len;
}

