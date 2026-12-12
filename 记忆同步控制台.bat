@echo off
chcp 65001 >nul
title Agent Memory Engine - 多端记忆同步控制台
node "%~dp0bin\mem-sync.mjs" panel
