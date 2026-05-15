# CMake toolchain for GW — LubanCat (192.168.10.1)
# aarch64 Cortex-A55, Ubuntu 20.04, GLIBC 2.31
# Toolchain: aarch64-linux-musl GCC 11.2.1 (static linking)
# Source: copied from old/babeld/tools/aarch64-linux-musl-cross

set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR aarch64)

set(TCHAIN_DIR "${CMAKE_CURRENT_LIST_DIR}/aarch64-linux-musl-cross")

set(CMAKE_C_COMPILER   "${TCHAIN_DIR}/bin/aarch64-linux-musl-gcc")
set(CMAKE_CXX_COMPILER "${TCHAIN_DIR}/bin/aarch64-linux-musl-g++")

# Static link musl libc — only building olsrd2_static, no dynamic targets
set(CMAKE_EXE_LINKER_FLAGS "-static" CACHE STRING "")

# Fix musl <netinet/if_ether.h> vs linux/if_ether.h redefinition conflict
add_compile_definitions(__UAPI_DEF_ETHHDR=0)

set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
