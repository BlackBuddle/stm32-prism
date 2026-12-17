"""Pure-Python zero-dependency Win32 serial driver and ST-LINK VCP registry discovery.

Supports Windows via ctypes.windll.kernel32 (CreateFileW / SetCommState /
SetCommTimeouts / ReadFile / WriteFile / CloseHandle) with an optional pyserial
fallback on non-Windows platforms.
"""

from __future__ import annotations

import ctypes
import sys
import threading
from typing import Dict, Optional

# Frozen ST-LINK V2-1 USB serial -> logical PRISM node role mapping
STLINK_SERIAL_MAP: Dict[str, str] = {
    "066AFF545178665067243948": "stm1",
    "0670FF555278665067093724": "stm2_i",
    "0667FF504955657867161730": "stm2_o",
}

IS_WINDOWS = sys.platform == "win32"

if IS_WINDOWS:
    from ctypes import wintypes

    INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    OPEN_EXISTING = 3
    PURGE_TXABORT = 0x0001
    PURGE_RXABORT = 0x0002
    PURGE_TXCLEAR = 0x0004
    PURGE_RXCLEAR = 0x0008

    # DCB fFlags bits: fBinary=1 (bit 0), fDtrControl=1 (bits 4..5), fRtsControl=1 (bits 12..13)
    DCB_FLAGS_8N1_DTR_RTS = 0x00000001 | 0x00000010 | 0x00001000

    class DCB(ctypes.Structure):
        _fields_ = [
            ("DCBlength", wintypes.DWORD),
            ("BaudRate", wintypes.DWORD),
            ("fFlags", wintypes.DWORD),
            ("wReserved", wintypes.WORD),
            ("XonLim", wintypes.WORD),
            ("XoffLim", wintypes.WORD),
            ("ByteSize", wintypes.BYTE),
            ("Parity", wintypes.BYTE),
            ("StopBits", wintypes.BYTE),
            ("XonChar", ctypes.c_char),
            ("XoffChar", ctypes.c_char),
            ("ErrorChar", ctypes.c_char),
            ("EofChar", ctypes.c_char),
            ("EvtChar", ctypes.c_char),
            ("wReserved1", wintypes.WORD),
        ]

    class COMMTIMEOUTS(ctypes.Structure):
        _fields_ = [
            ("ReadIntervalTimeout", wintypes.DWORD),
            ("ReadTotalTimeoutMultiplier", wintypes.DWORD),
            ("ReadTotalTimeoutConstant", wintypes.DWORD),
            ("WriteTotalTimeoutMultiplier", wintypes.DWORD),
            ("WriteTotalTimeoutConstant", wintypes.DWORD),
        ]

    def _get_kernel32():
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)

        k32.CreateFileW.argtypes = [
            wintypes.LPCWSTR,
            wintypes.DWORD,
            wintypes.DWORD,
            wintypes.LPVOID,
            wintypes.DWORD,
            wintypes.DWORD,
            wintypes.HANDLE,
        ]
        k32.CreateFileW.restype = wintypes.HANDLE

        k32.GetCommState.argtypes = [wintypes.HANDLE, ctypes.POINTER(DCB)]
        k32.GetCommState.restype = wintypes.BOOL

        k32.SetCommState.argtypes = [wintypes.HANDLE, ctypes.POINTER(DCB)]
        k32.SetCommState.restype = wintypes.BOOL

        k32.SetCommTimeouts.argtypes = [wintypes.HANDLE, ctypes.POINTER(COMMTIMEOUTS)]
        k32.SetCommTimeouts.restype = wintypes.BOOL

        k32.PurgeComm.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        k32.PurgeComm.restype = wintypes.BOOL

        k32.ReadFile.argtypes = [
            wintypes.HANDLE,
            wintypes.LPVOID,
            wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD),
            wintypes.LPVOID,
        ]
        k32.ReadFile.restype = wintypes.BOOL

        k32.WriteFile.argtypes = [
            wintypes.HANDLE,
            wintypes.LPCVOID,
            wintypes.DWORD,
            ctypes.POINTER(wintypes.DWORD),
            wintypes.LPVOID,
        ]
        k32.WriteFile.restype = wintypes.BOOL

        k32.CloseHandle.argtypes = [wintypes.HANDLE]
        k32.CloseHandle.restype = wintypes.BOOL
        return k32

    _KERNEL32 = _get_kernel32()
else:
    _KERNEL32 = None


class SerialPortError(OSError):
    """Raised when opening or operating on a serial port fails."""


class WinSerialPort:
    """Thread-safe serial port wrapper using Win32 kernel32 (or pyserial fallback)."""

    def __init__(
        self,
        port: str,
        baudrate: int = 115200,
        read_timeout_ms: int = 20,
        write_timeout_ms: int = 100,
    ) -> None:
        self.port = port
        self.baudrate = baudrate
        self.read_timeout_ms = read_timeout_ms
        self.write_timeout_ms = write_timeout_ms
        self._handle: Optional[int] = None
        self._pyserial = None
        self._lock = threading.Lock()
        self._open_port()

    @property
    def is_open(self) -> bool:
        if IS_WINDOWS:
            return self._handle is not None and self._handle != INVALID_HANDLE_VALUE
        return self._pyserial is not None and bool(getattr(self._pyserial, "is_open", False))

    def _open_port(self) -> None:
        if IS_WINDOWS:
            device_path = self.port if self.port.startswith("\\\\.\\") else f"\\\\.\\{self.port}"
            handle = _KERNEL32.CreateFileW(
                device_path,
                GENERIC_READ | GENERIC_WRITE,
                0,
                None,
                OPEN_EXISTING,
                0,
                None,
            )
            if handle is None or handle == INVALID_HANDLE_VALUE:
                err = ctypes.get_last_error()
                raise SerialPortError(err, f"CreateFileW failed for {self.port} (err={err})")

            try:
                dcb = DCB()
                dcb.DCBlength = ctypes.sizeof(DCB)
                if not _KERNEL32.GetCommState(handle, ctypes.byref(dcb)):
                    err = ctypes.get_last_error()
                    raise SerialPortError(err, f"GetCommState failed for {self.port} (err={err})")

                dcb.BaudRate = self.baudrate
                dcb.ByteSize = 8
                dcb.Parity = 0  # NOPARITY
                dcb.StopBits = 0  # ONESTOPBIT
                dcb.fFlags = DCB_FLAGS_8N1_DTR_RTS
                if not _KERNEL32.SetCommState(handle, ctypes.byref(dcb)):
                    err = ctypes.get_last_error()
                    raise SerialPortError(err, f"SetCommState failed for {self.port} (err={err})")

                timeouts = COMMTIMEOUTS(
                    ReadIntervalTimeout=5,
                    ReadTotalTimeoutMultiplier=0,
                    ReadTotalTimeoutConstant=self.read_timeout_ms,
                    WriteTotalTimeoutMultiplier=0,
                    WriteTotalTimeoutConstant=self.write_timeout_ms,
                )
                if not _KERNEL32.SetCommTimeouts(handle, ctypes.byref(timeouts)):
                    err = ctypes.get_last_error()
                    raise SerialPortError(err, f"SetCommTimeouts failed for {self.port} (err={err})")

                _KERNEL32.PurgeComm(
                    handle,
                    PURGE_RXCLEAR | PURGE_TXCLEAR | PURGE_RXABORT | PURGE_TXABORT,
                )
                self._handle = handle
            except Exception:
                _KERNEL32.CloseHandle(handle)
                raise
        else:
            try:
                import serial  # type: ignore
            except ImportError as exc:
                raise SerialPortError(
                    "pyserial is required on non-Windows platforms"
                ) from exc
            self._pyserial = serial.Serial(
                port=self.port,
                baudrate=self.baudrate,
                bytesize=8,
                parity="N",
                stopbits=1,
                timeout=self.read_timeout_ms / 1000.0,
                write_timeout=self.write_timeout_ms / 1000.0,
            )

    def read(self, size: int = 1024) -> bytes:
        """Read up to `size` bytes within read_timeout_ms."""
        if not self.is_open:
            return b""
        if IS_WINDOWS:
            handle = self._handle
            if handle is None or handle == INVALID_HANDLE_VALUE:
                return b""
            buf = ctypes.create_string_buffer(size)
            bytes_read = wintypes.DWORD(0)
            ok = _KERNEL32.ReadFile(
                handle,
                buf,
                size,
                ctypes.byref(bytes_read),
                None,
            )
            if not ok:
                err = ctypes.get_last_error()
                raise SerialPortError(err, f"ReadFile failed on {self.port} (err={err})")
            return buf.raw[: bytes_read.value]
        return self._pyserial.read(size)

    def write(self, data: bytes) -> int:
        """Write raw bytes to the serial port."""
        if not data:
            return 0
        with self._lock:
            if not self.is_open:
                raise SerialPortError(f"Port {self.port} is closed")
            if IS_WINDOWS:
                bytes_written = wintypes.DWORD(0)
                ok = _KERNEL32.WriteFile(
                    self._handle,
                    data,
                    len(data),
                    ctypes.byref(bytes_written),
                    None,
                )
                if not ok:
                    err = ctypes.get_last_error()
                    raise SerialPortError(err, f"WriteFile failed on {self.port} (err={err})")
                return int(bytes_written.value)
            return int(self._pyserial.write(data))

    def close(self) -> None:
        """Close the underlying handle cleanly."""
        with self._lock:
            if IS_WINDOWS:
                if self._handle is not None and self._handle != INVALID_HANDLE_VALUE:
                    _KERNEL32.CloseHandle(self._handle)
                self._handle = None
            elif self._pyserial is not None:
                try:
                    self._pyserial.close()
                finally:
                    self._pyserial = None

    def __enter__(self) -> "WinSerialPort":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()


def _read_active_com_ports() -> Optional[set[str]]:
    """Return active COM port names from HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM, if readable."""
    if not IS_WINDOWS:
        return None
    try:
        import winreg

        active: set[str] = set()
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DEVICEMAP\SERIALCOMM") as key:
            idx = 0
            while True:
                try:
                    _, val, _ = winreg.EnumValue(key, idx)
                    if isinstance(val, str) and val.upper().startswith("COM"):
                        active.add(val.upper())
                    idx += 1
                except OSError:
                    break
        return active
    except OSError:
        return None


def _enum_subkeys(winreg_mod, parent_key) -> list[str]:
    names: list[str] = []
    idx = 0
    while True:
        try:
            names.append(winreg_mod.EnumKey(parent_key, idx))
            idx += 1
        except OSError:
            break
    return names


def _read_port_name(winreg_mod, device_key) -> Optional[str]:
    try:
        with winreg_mod.OpenKey(device_key, "Device Parameters") as params:
            val, _ = winreg_mod.QueryValueEx(params, "PortName")
            if isinstance(val, str) and val.strip():
                return val.strip().upper()
    except OSError:
        return None
    return None


def discover_stlink_ports(
    serial_map: Optional[Dict[str, str]] = None,
    only_active: bool = True,
) -> Dict[str, str]:
    """Auto-discover ST-LINK VCP COM ports via Windows Registry.

    Inspects `HKLM\\SYSTEM\\CurrentControlSet\\Enum\\USB\\VID_0483&PID_374B`
    (both direct `Device Parameters\\PortName` and composite `MI_02` children
    linked by `ParentIdPrefix`) and maps known ST-LINK USB serials to
    `{"stm1": "COMx", "stm2_i": "COMy", "stm2_o": "COMz"}`.
    Returns `{}` gracefully on non-Windows or if no boards are found.
    """
    if not IS_WINDOWS:
        return {}

    try:
        import winreg
    except ImportError:
        return {}

    target_map = {k.upper(): v for k, v in (serial_map or STLINK_SERIAL_MAP).items()}
    active_ports = _read_active_com_ports() if only_active else None

    found: Dict[str, str] = {}
    parent_prefix_to_role: Dict[str, str] = {}

    base_path = r"SYSTEM\CurrentControlSet\Enum\USB\VID_0483&PID_374B"
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base_path) as usb_key:
            for serial_subkey in _enum_subkeys(winreg, usb_key):
                role = target_map.get(serial_subkey.upper())
                if not role:
                    continue
                try:
                    with winreg.OpenKey(usb_key, serial_subkey) as dev_key:
                        port_name = _read_port_name(winreg, dev_key)
                        if port_name:
                            if active_ports is None or port_name in active_ports:
                                found[role] = port_name
                        try:
                            prefix, _ = winreg.QueryValueEx(dev_key, "ParentIdPrefix")
                            if isinstance(prefix, str) and prefix.strip():
                                parent_prefix_to_role[prefix.strip().upper()] = role
                        except OSError:
                            pass
                except OSError:
                    continue
    except OSError:
        return {}

    # Also check composite VCP interface (MI_02 / MI_01) for ST-LINK V2-1 boards
    if len(found) < len(target_map):
        for mi_suffix in ("MI_02", "MI_01"):
            mi_path = f"{base_path}&{mi_suffix}"
            try:
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, mi_path) as mi_key:
                    for inst_name in _enum_subkeys(winreg, mi_key):
                        inst_upper = inst_name.upper()
                        role = None
                        for prefix, r in parent_prefix_to_role.items():
                            if inst_upper.startswith(prefix):
                                role = r
                                break
                        if role is None:
                            for ser, r in target_map.items():
                                if ser in inst_upper:
                                    role = r
                                    break
                        if not role or role in found:
                            continue
                        try:
                            with winreg.OpenKey(mi_key, inst_name) as dev_key:
                                port_name = _read_port_name(winreg, dev_key)
                                if port_name and (active_ports is None or port_name in active_ports):
                                    found[role] = port_name
                        except OSError:
                            continue
            except OSError:
                continue

    return found
