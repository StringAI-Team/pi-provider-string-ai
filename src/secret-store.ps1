param([ValidateSet('protect','unprotect','acl-set','acl-check','acl-check-batch','publish')][string]$Operation)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    $inputBytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    if ($Operation -eq 'publish') {
        # Compile only for native publication, never for ordinary ACL checks.
        Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;
public static class PrivatePublication {
    [StructLayout(LayoutKind.Sequential)] struct Info {
        public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct RenameInfo {
        public byte Replace; public IntPtr Root; public uint Length; public char Name;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h, out Info info);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h, int kind, IntPtr data, uint length);
    [DllImport("advapi32.dll")] static extern uint GetSecurityInfo(SafeFileHandle h, int type, uint flags, out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll")] static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    static SafeFileHandle Open(string path, uint access, uint share) {
        var h = CreateFile(path, access, share, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (h.IsInvalid) { int error = Marshal.GetLastWin32Error(); h.Dispose(); throw new Win32Exception(error); }
        return h;
    }
    static Info Inspect(SafeFileHandle h, bool directory) {
        Info info;
        if (!GetFileInformationByHandle(h,out info)) throw new Win32Exception();
        if ((info.Attributes & 0x400) != 0 || ((info.Attributes & 0x10) != 0) != directory || (!directory && info.Links != 1)) throw new IOException();
        return info;
    }
    static void PrivateAcl(SafeFileHandle h) {
        IntPtr owner, group, dacl, sacl, descriptor;
        if (GetSecurityInfo(h,1,5,out owner,out group,out dacl,out sacl,out descriptor) != 0) throw new IOException();
        try {
            byte[] bytes = new byte[GetSecurityDescriptorLength(descriptor)];
            Marshal.Copy(descriptor,bytes,0,bytes.Length);
            var acl = new RawSecurityDescriptor(bytes,0);
            var sid = WindowsIdentity.GetCurrent().User;
            if (acl.Owner != sid || (acl.ControlFlags & ControlFlags.DiscretionaryAclProtected) == 0 || acl.DiscretionaryAcl == null || acl.DiscretionaryAcl.Count == 0) throw new IOException();
            foreach (GenericAce entry in acl.DiscretionaryAcl) {
                var rule = entry as CommonAce;
                if (rule == null || rule.IsCallback || rule.AceQualifier != AceQualifier.AccessAllowed || rule.SecurityIdentifier != sid || (rule.AceFlags & AceFlags.Inherited) != 0 || (rule.AccessMask & 0x1f01ff) != 0x1f01ff) throw new IOException();
            }
        } finally { LocalFree(descriptor); }
    }
    public static bool Publish(string source, string destination, string volume, string index, string links, bool replace) {
        var parents = new List<SafeFileHandle>();
        SafeFileHandle file = null;
        bool owned = false, published = false;
        try {
            source = Path.GetFullPath(source); destination = Path.GetFullPath(destination);
            string directory = Path.GetDirectoryName(source);
            if (source.Length < 3 || source[1] != ':' || source.Substring(2).Contains(":") || destination.Substring(2).Contains(":") || !String.Equals(directory,Path.GetDirectoryName(destination),StringComparison.OrdinalIgnoreCase) || String.Equals(source,destination,StringComparison.OrdinalIgnoreCase)) throw new IOException();
            // Pin every ancestor against rename/reparse replacement through publication.
            var paths = new List<string>();
            for (string p = directory; p != null; p = Path.GetDirectoryName(p)) paths.Add(p);
            paths.Reverse();
            foreach (string p in paths) {
                var h = Open(p,0x20080,3); parents.Add(h); Inspect(h,true);
            }
            PrivateAcl(parents[parents.Count-1]);
            // No share-write/delete: checked ACL and identity belong to this pinned handle.
            file = Open(source,0x30080,1);
            Info info = Inspect(file,false);
            if (info.Volume.ToString() != volume || (((ulong)info.IndexHigh << 32) | info.IndexLow).ToString() != index || links != "1") throw new IOException();
            owned = true;
            PrivateAcl(file);
            try {
                using (var target = Open(destination,0x20080,7)) {
                    Inspect(target,false); PrivateAcl(target);
                    if (!replace) throw new IOException();
                }
            } catch (Win32Exception ex) { if (ex.NativeErrorCode != 2) throw; }
            byte[] name = System.Text.Encoding.Unicode.GetBytes(destination);
            int offset = (int)Marshal.OffsetOf(typeof(RenameInfo),"Name");
            int size = Math.Max(Marshal.SizeOf(typeof(RenameInfo)),offset+name.Length+2);
            IntPtr data = Marshal.AllocHGlobal(size);
            try {
                Marshal.Copy(new byte[size],0,data,size);
                Marshal.WriteByte(data,replace ? (byte)1 : (byte)0);
                Marshal.WriteInt32(data,(int)Marshal.OffsetOf(typeof(RenameInfo),"Length"),name.Length);
                Marshal.Copy(name,0,IntPtr.Add(data,offset),name.Length);
                if (!SetFileInformationByHandle(file,3,data,(uint)size)) throw new Win32Exception();
                published = true;
            } finally { Marshal.FreeHGlobal(data); }
            return true;
        } catch { return false; }
        finally {
            // Delete only the verified handle, never whatever now occupies a path.
            if (owned && !published && file != null) {
                IntPtr disposition = Marshal.AllocHGlobal(4);
                try { Marshal.WriteInt32(disposition,1); SetFileInformationByHandle(file,4,disposition,4); }
                finally { Marshal.FreeHGlobal(disposition); }
            }
            if (file != null) file.Dispose();
            for (int i=parents.Count-1; i>=0; i--) parents[i].Dispose();
        }
    }
}
'@
        $request = [Text.Encoding]::UTF8.GetString($inputBytes) | ConvertFrom-Json
        $ok = [PrivatePublication]::Publish($request.source,$request.destination,$request.dev,$request.ino,$request.nlink,$request.replace)
        if ($ok) { [Console]::Out.Write('T0s=') } else { [Console]::Out.Write('UkVKRUNURUQ=') }
        exit 0
    }
    if ($Operation -eq 'acl-set' -or $Operation -eq 'acl-check' -or $Operation -eq 'acl-check-batch') {
        if ($Operation -eq 'acl-check-batch') {
            $paths = [Text.Encoding]::UTF8.GetString($inputBytes) | ConvertFrom-Json
        } else { $paths = @([Text.Encoding]::UTF8.GetString($inputBytes)) }
        if ($paths.Count -eq 0 -or $paths.Count -gt 32) { throw '检查范围无效' }
        foreach ($path in $paths) {
        $item = Get-Item -LiteralPath $path -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw '路径不安全' }
        $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
        if ($Operation -eq 'acl-set') {
            if ($item.PSIsContainer) {
                $acl = New-Object System.Security.AccessControl.DirectorySecurity
                $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
            } else {
                $acl = New-Object System.Security.AccessControl.FileSecurity
                $inherit = [System.Security.AccessControl.InheritanceFlags]::None
            }
            $acl.SetOwner($sid)
            $acl.SetAccessRuleProtection($true, $false)
            $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', $inherit, 'None', 'Allow')
            $acl.AddAccessRule($rule)
            Set-Acl -LiteralPath $path -AclObject $acl
        }
        $acl = Get-Acl -LiteralPath $path
        if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { throw '访问控制不安全' }
        $rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
        if ($rules.Count -eq 0) { throw '缺少访问控制' }
        foreach ($rule in $rules) {
            if ($rule.IdentityReference.Value -ne $sid.Value -or $rule.AccessControlType -ne 'Allow' -or $rule.IsInherited -or ($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::FullControl) -ne [System.Security.AccessControl.FileSystemRights]::FullControl) { throw '访问控制不安全' }
        }
        }
        [Console]::Out.Write('T0s=')
        exit 0
    }
    Add-Type -AssemblyName System.Security
    $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    if ($Operation -eq 'protect') {
        $result = [System.Security.Cryptography.ProtectedData]::Protect($inputBytes, $null, $scope)
        $check = [System.Security.Cryptography.ProtectedData]::Unprotect($result, $null, $scope)
        if ([Convert]::ToBase64String($check) -cne [Convert]::ToBase64String($inputBytes)) { throw '校验失败' }
        [Array]::Clear($check, 0, $check.Length)
    } else {
        $result = [System.Security.Cryptography.ProtectedData]::Unprotect($inputBytes, $null, $scope)
    }
    [Console]::Out.Write([Convert]::ToBase64String($result))
    [Array]::Clear($inputBytes, 0, $inputBytes.Length)
    [Array]::Clear($result, 0, $result.Length)
} catch {
    [Console]::Error.Write('受保护秘密存储操作失败')
    exit 1
}
