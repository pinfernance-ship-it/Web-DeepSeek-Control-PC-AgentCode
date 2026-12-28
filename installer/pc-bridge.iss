#define AppName "PC Bridge for DeepSeek"
#define AppPublisher "PC Bridge"
#ifndef AppVersion
  #define AppVersion "1.2.0"
#endif

[Setup]
AppId={{9E6C2F5A-4B7D-4C1E-8A3F-2D5E7B9C1A64}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
VersionInfoVersion={#AppVersion}.0
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} Setup
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\PC Bridge for DeepSeek
DefaultGroupName=PC Bridge for DeepSeek
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\dist
OutputBaseFilename=PC-Bridge-Setup-{#AppVersion}
SetupIconFile=..\assets\pc-bridge.ico
UninstallDisplayIcon={app}\assets\pc-bridge.ico
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ShowLanguageDialog=no
AllowNoIcons=yes
InfoAfterFile=finish-info.txt
UsePreviousAppDir=yes
UsePreviousTasks=yes
CloseApplications=no
RestartApplications=no

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\build\installer-stage\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "stop-running.ps1"; Flags: dontcopy

[Icons]
Name: "{autoprograms}\PC Bridge for DeepSeek\PC Bridge for DeepSeek"; Filename: "{app}\start-bridge.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\assets\pc-bridge.ico"; Comment: "Запустить PC Bridge и открыть чат DeepSeek"
Name: "{autoprograms}\PC Bridge for DeepSeek\Открыть папку расширения для Chrome"; Filename: "{sys}\explorer.exe"; Parameters: """{app}\extension"""; WorkingDir: "{app}"; Comment: "Папка, которую нужно выбрать при загрузке расширения в Chrome"
Name: "{autoprograms}\PC Bridge for DeepSeek\Удалить PC Bridge for DeepSeek"; Filename: "{uninstallexe}"
Name: "{autodesktop}\PC Bridge for DeepSeek"; Filename: "{app}\start-bridge.cmd"; WorkingDir: "{app}"; IconFilename: "{app}\assets\pc-bridge.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\start-bridge.cmd"; WorkingDir: "{app}"; Description: "Запустить PC Bridge for DeepSeek"; Flags: nowait postinstall skipifsilent shellexec

[UninstallDelete]
Type: files; Name: "{app}\config.json"
Type: files; Name: "{app}\extension\config.js"
Type: files; Name: "{app}\.pcbridge-state-*.json"
Type: filesandordirs; Name: "{app}\browser-profile"
Type: filesandordirs; Name: "{app}\screenshots"
Type: filesandordirs; Name: "{app}\runtime"
Type: dirifempty; Name: "{app}\extension"
Type: dirifempty; Name: "{app}"

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
  Args: String;
begin
  Result := '';
  ExtractTemporaryFile('stop-running.ps1');
  Args := '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' +
    ExpandConstant('{tmp}\stop-running.ps1') + '" -AppDir "' + ExpandConstant('{app}') + '"';
  Exec('powershell.exe', Args, '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(700);
end;
