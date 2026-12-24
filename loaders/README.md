# Bundled MediaTek DA files

Place the six MTKClient loader binaries in this directory:

- `MTK_AllInOne_DA_2625.bin`
- `MTK_AllInOne_DA_7687.bin`
- `MTK_AllInOne_DA_iot.bin`
- `MTK_AllInOne_DA_mt6590.bin`
- `MTK_DA_V5.bin`
- `MTK_DA_V6.bin`

MTKWeb checks these exact relative paths from GitHub Pages. The binary files are not included by this README-only commit; add them to this folder using Git or GitHub's upload interface after confirming you have permission to redistribute them.

The current browser-side scan checks file availability only. It does not parse DA headers, select a compatible loader, upload a DA, or execute it. Those features require a separate, validated JavaScript port of MTKClient's DA parser and USB protocol.
