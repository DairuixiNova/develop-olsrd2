cmake_minimum_required(VERSION 3.10 FATAL_ERROR)
project(olsrd2-embedded C)

# Toolchain file for cross-compilation (set via -DCMAKE_TOOLCHAIN_FILE=)
# Example: cmake -DCMAKE_TOOLCHAIN_FILE=toolchain/arm-linux-gnueabihf.cmake ..

# Forward common options to OONF
option(OONF_NO_TESTING "Disable tests" ON)
option(OONF_NO_WERROR "Disable -Werror" OFF)

# Add the upstream OONF build
add_subdirectory(upstream/OONF)
