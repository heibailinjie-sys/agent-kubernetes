import time

print("\033[1;36m◆ CodeAgent   \033[0m模拟终端  /  不执行任何真实命令\n")
while True:
    try:
        s = input("\033[1;32m❯ \033[0m")
        if not s.strip():
            continue
        for line in [
            "收到，以下为预设演示输出。",
            "\033[36m● Bash\033[0m  npu-smi info",
            "  NPU 3   •   Busy     51.8 GB",
            "  NPU 5   •   Idle      0.0 GB",
            "\033[36m● Read\033[0m  serve_decode.sh",
            "  NPU_ID=3   NUMA_NODE=4",
            "\033[32m✓\033[0m 3 号卡正在使用，未启动服务。\n",
        ]:
            time.sleep(0.85)
            print(line)
    except KeyboardInterrupt:
        print("\n已中断模拟任务。")
    except EOFError:
        break
