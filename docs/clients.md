# Choose a client

## Web

Open your bridge URL in a browser. Follow [the pairing steps](pairing.md) on each device. You can use the web app on a phone without building anything else.

## Windows

Download the [latest Windows installer](https://github.com/ofvcode/jord/releases/latest) or build from source. After the first launch, use the tray menu to check for updates and install when ready. See [release details](releases.md).

Build from a clean checkout on Windows with the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), including WebView2, Rust and the MSVC build tools.

```powershell
cd desktop/src-tauri
cargo build --release
.\target\release\jord-desktop.exe
```

Enter your private HTTPS address or the loopback address if the bridge is forwarded locally. Pair on the bridge page. **Ctrl + Shift + J** shows or hides the window. Use **Disconnect** before choosing **Change bridge** from the tray.

## iPhone and iPad

Use a Mac with Xcode 26 and an iOS 17+ device. Keep the web folder beside ios because the app uses the same mascot artwork.

```sh
brew install xcodegen
cd ios
xcodegen generate
open Jord.xcodeproj
```

Choose your signing team, enable automatic signing and set a unique bundle ID. Run on your device. Tap **Configure Jord Bridge** and enter your [private HTTPS origin](pairing.md) and a fresh pairing code. Each device keeps its own session in Keychain.
