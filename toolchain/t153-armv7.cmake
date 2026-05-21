# CMake toolchain for T153-Tronlong Mesh Node
# ARMv7 Cortex-A7, musl libc static linking
# Toolchain: arm-linux-musleabihf GCC 11.2.1

set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR arm)

set(TCHAIN_DIR "${CMAKE_CURRENT_LIST_DIR}/arm-linux-musleabihf-cross")

set(CMAKE_C_COMPILER   "${TCHAIN_DIR}/bin/arm-linux-musleabihf-gcc")
set(CMAKE_CXX_COMPILER "${TCHAIN_DIR}/bin/arm-linux-musleabihf-g++")

# Static link musl libc
set(CMAKE_EXE_LINKER_FLAGS "-static" CACHE STRING "")

# Fix musl <netinet/if_ether.h> vs linux/if_ether.h redefinition conflict
add_compile_definitions(__UAPI_DEF_ETHHDR=0)

set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
