# CMake toolchain for T153-Tronlong (192.168.10.129)
# ARMv7 Cortex-A7, Buildroot 2022.05, GLIBC 2.34
# Local toolchain: Linaro GCC 11.3.1 (copied from t153-sdk)

set(CMAKE_SYSTEM_NAME Linux)
set(CMAKE_SYSTEM_PROCESSOR arm)

set(TCHAIN_DIR "${CMAKE_CURRENT_LIST_DIR}/gcc-linaro-11.3.1-2022.06-x86_64_arm-linux-gnueabihf")
set(CMAKE_SYSROOT "${TCHAIN_DIR}/arm-linux-gnueabihf/libc")

set(CMAKE_C_COMPILER   "${TCHAIN_DIR}/bin/arm-linux-gnueabihf-gcc")
set(CMAKE_CXX_COMPILER "${TCHAIN_DIR}/bin/arm-linux-gnueabihf-g++")

set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
