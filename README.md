# TalkMix

A soundboard for Windows. It mixes sound pads, a music player and the sound of one program (Firefox, for example) with your voice, and sends the mix out as your microphone. For each source you choose how loud the other side hears it ("They hear") and how loud you hear it yourself ("You hear").

## State of the project

Early preview. Please read this before you try it.

- Built and tried on one PC only: Windows 11, in English, with Microsoft Edge and Node.js 24.
- There is no installer yet. You build two small helper programs yourself (one command, see below) and start TalkMix from its folder.
- The programs are not signed, so Windows may warn when you start them. If "Smart App Control" is switched on in Windows 11, Windows may refuse to start programs that were built on your own PC. This was not tried.
- Not proven yet: building from a downloaded zip on a second PC, hotkeys inside a full-screen game, a phone camera reading the square code, Windows 10, Windows in other languages, and the Windows Firewall question on a second PC.
- None of the button tools named below has been tried with TalkMix yet.
- TalkMix changes the Windows default microphone while it is open. Read "What TalkMix changes on your PC" first.

## What you need

- Windows 10 or 11, 64-bit. (Only Windows 11 was tried.) Sending the sound of one program needs Windows 10 version 2004 or newer.
- Node.js 22 or newer. Get the Windows Installer (the version marked LTS) from nodejs.org and install it with the choices it suggests. TalkMix needs no extra packages.
- Microsoft Edge, which comes with Windows. TalkMix's window is an Edge window. If Edge is missing, TalkMix looks for Chrome and then Brave. If it finds none of them, the page opens in your default browser, where sending into the cable may not work.
- VB-CABLE, a virtual audio cable. It is donationware by VB-Audio, from www.vb-cable.com, and a separate program that is not part of TalkMix. Installing it needs administrator rights and a restart. "First sound in Discord" below says how.
- Optional: Firefox 115 or newer for the add-on, and a phone on the same Wi-Fi for the phone remote.

## Build and start

1. Download this folder as a zip file from the repository page. Right-click the zip and choose **Extract All**. Do not start anything from inside the zip: the files must sit together in a normal folder.
2. Open the `helper` folder and double-click `build.cmd`. If Windows asks whether you really want to run it, choose **Run** (or **More info** and then **Run anyway**). A black window opens for a few seconds. It builds `TalkMix.exe` and `bin\tmhelper.exe` with the C# compiler that comes with Windows; nothing else has to be installed for this. When it says "Done. TalkMix.exe is ready.", press a key to close it. If it says something else, it tells you what to check. You only do this once.
3. Double-click `TalkMix.exe`. The first time, click **Allow** when the window asks for the microphone.

Closing the window quits TalkMix a few seconds later.

`node server.js` in a terminal starts it too. Without `bin\tmhelper.exe` the window still works, but there are no hotkeys, no program sound, and the Windows default microphone is left alone.

If `TalkMix.exe` shows a message instead of the window:

- "TalkMix needs Node.js and could not start it": Node.js is not installed, or `node` is not found. Install it from nodejs.org (see "What you need") and try again.
- "Another program is using port 38917": close that program and try again.
- "server.js is missing next to TalkMix.exe": the files were separated. Keep `TalkMix.exe`, `server.js`, `public`, `phone` and `bin` in one folder.

## First sound in Discord

Windows has no built-in way for a program to pretend to be a microphone. TalkMix sends its mix into a virtual cable, and Discord or your game listens to the other end of that cable.

1. Install VB-CABLE: download the zip from www.vb-cable.com and extract it (right-click, **Extract All**). In the extracted folder, right-click `VBCABLE_Setup_x64.exe`, choose **Run as administrator** and install the driver. Then restart the PC. It adds "CABLE Input" and "CABLE Output".
2. After the restart, open Windows Settings > System > Sound. Make sure Output is your speakers or headphones and Input is your real microphone. Installing the cable can change both, and then you hear nothing.
3. Start TalkMix. It finds "CABLE Input" by itself. The chips at the top get green dots: one says "Mic: " and the name of your microphone, one starts with "Sending to: CABLE Input", and one says "Windows microphone: TalkMix".
4. Press **Add sounds** and pick a sound file (mp3, wav, ogg, m4a, flac or opus), or drop files onto the pads.
5. In Discord, under Voice & Video, leave the input device on "Default" or set it to **CABLE Output**.
6. In the same place, switch off Noise Suppression (Krisp), Echo Cancellation and Automatic Gain Control, and switch off "Automatically determine input sensitivity" with the slider all the way to the left. Otherwise Discord filters the pads and music out. Other voice apps have the same kind of settings.
7. Click the pad.

If the other side hears nothing, press **Not heard?** in TalkMix. It shows what TalkMix sees and what to check. **Hear what they hear** records five seconds of what is being sent and plays it back to you only.

On a PC without the cable, pads and music play for you only and nothing is sent.

Do not make "CABLE Output" the microphone inside TalkMix, and do not make "CABLE Input" your Windows default speaker: sound would loop or vanish. (Step 2 above shows where Windows keeps that setting.)

TalkMix looks for the cable and for your microphone by their English names ("CABLE Input", "Default - ", "Hands-Free"). On Windows in another language you may have to pick the devices by hand under **Devices & setup**.

## What TalkMix changes on your PC

- **The Windows default microphone.** While TalkMix is open and sending into the virtual cable, it makes "CABLE Output" the Windows default microphone, and takes it back if Windows or you change it. Every app left on "Default" then hears the mix, work calls too. When you close TalkMix it puts your old microphone back. You can switch this off under **Devices & setup**. If the PC loses power or TalkMix is ended by force, "CABLE Output" can stay the default and every app hears silence: start TalkMix once and close it, or choose your microphone again in Windows Settings > System > Sound > Input. This uses a part of Windows that Microsoft does not document, so a Windows update could stop it working.
- **Hotkeys.** Hotkeys are system-wide: while TalkMix is running, a key you give to a pad is taken away from every other program and game. They are released when TalkMix closes.
- **Your microphone.** TalkMix keeps your microphone open for as long as its window is open. Your voice is mixed on this PC and goes only to the device the mix is sent to, normally the virtual cable. TalkMix does not save it to disk. ("Hear what they hear" keeps five seconds in memory, plays them back to you and drops them.)
- **A folder.** TalkMix keeps everything in `%APPDATA%\TalkMix`: your settings, copies of the sounds you added, and the profile of its Edge window.
- **The window.** TalkMix's window is Microsoft Edge running with its own separate profile, kept in `%APPDATA%\TalkMix\window-profile`. Your normal Edge, its history and its passwords are not used. Edge itself may still contact Microsoft from that profile, as Edge always does. In Task Manager you see Node.js, tmhelper and a Microsoft Edge window.
- **Two ports.** TalkMix listens on port 38917, on this PC only. The phone remote, when you switch it on, listens on port 38918 on your home network.
- **Nothing else.** TalkMix installs no driver and no service, and does not start with Windows. VB-CABLE is a driver, and you install and remove that yourself.

## The window

- **Who hears what**: one row per source. "They hear" is the level in your outgoing microphone, "You hear" is the level in your own headphones.
- **Sound pads**: click to play, right-click to stop, pencil to edit (name, colour, volume, hotkey). Drag a pad onto another to move it. The search box finds a pad by part of its name.
- **Hotkeys**: letters, digits and other typing keys need Ctrl, Alt or Win beside them. F keys (F1 to F24) and the numpad can be used alone.
- **Music**: a playlist with seek, shuffle and repeat.
- **Program sound**: the last row in "Who hears what". It is named after the program (Firefox at first) and has a switch. When switched on, everything that program plays goes into your outgoing mix. Firefox is the default; Chrome, Brave, Spotify or VLC can be picked under **Devices & setup**. You keep hearing it as normal. It is off again every time TalkMix starts.
- **Devices & setup**: pick microphone and devices, set a "Stop all" hotkey, switch on the phone remote.

Everyone who hears your microphone hears everything that program plays, including other people's voices if it is a call or a stream. Ask them first: passing on or recording people without their consent is against the law in some places. The same goes for music and clips you do not have the rights to. You are responsible for what you send.

## Firefox add-on

Folder `firefox-addon`. It gives Firefox a toolbar button to switch "send Firefox sound" on and off, set how loud they hear it, choose which tabs are heard ("Only this" mutes the other noisy tabs), and play pads.

A copy that stays installed has to be signed by Mozilla. A signed copy is not offered for download yet. To try the add-on now, load it for one Firefox session:

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Press **Load Temporary Add-on** and pick `firefox-addon\manifest.json`.

Firefox removes a temporary add-on when it restarts.

The add-on can see the titles and addresses of your open tabs and can mute tabs. It uses them only to list the tabs that are making sound. It sends none of this to TalkMix or anywhere else; it talks only to TalkMix on this PC. Sound from private windows is sent as well.

## Control TalkMix from other tools

Button tools such as Stream Deck, Macro Deck or Bitfocus Companion can press your pads, as long as they run on the same PC as TalkMix. (None of them has been tried yet.)

The simple way is a hotkey: give the pad a hotkey in TalkMix (the pencil on the pad) and let the button press that key. F13 to F24 are good choices, because no keyboard has them.

The other way is a web request. The button tool must be able to send a POST request with a header and a body. With some tools that needs a plug-in.

- Address: `http://127.0.0.1:38917/api/cmd`
- Method: `POST`
- Header: `Content-Type: application/json`
- Body: one line from this table

| What the button does | Body |
| --- | --- |
| Play a pad, by its name | `{"type":"play","name":"Airhorn"}` |
| Play a pad, by its place (1 is the first pad) | `{"type":"play","slot":1}` |
| Play a pad, by its id | `{"type":"play","id":"<pad id>"}` |
| Stop one pad (by `name`, `slot` or `id`) | `{"type":"stopPad","name":"Airhorn"}` |
| Stop everything | `{"type":"stopAll"}` |
| Music: play or pause | `{"type":"music","action":"toggle"}` |
| Music: next song | `{"type":"music","action":"next"}` |
| Music: previous song | `{"type":"music","action":"prev"}` |

- The pencil on a pad opens its settings. **Copy** there gives this text ready to paste, with the pad's name filled in (if two pads share a name, it uses the pad's id instead, so the right one plays).
- The name must be the whole name; capitals do not matter. If two pads have the same name, the first one plays. Give only one of `name`, `slot` and `id`.
- A pad's id changes when you remove the sound and add it again, so the name is usually the better choice. All ids are listed at `http://127.0.0.1:38917/api/state`.
- This only works from the same PC, and the address must be typed with `127.0.0.1`. The PC's name or its network address will not work. For a phone, see "Phone remote" below.
- The reply is `{"ok":true,"engines":1}` when TalkMix's window got the command. When the window is not open the reply has status 409 and says `{"ok":false,"error":"TalkMix's window is not open, so nothing was played."}`. A pad that does not exist gives status 404 and `{"error":"no such pad"}`; anything else TalkMix does not understand gives status 400.
- To try it by hand, open Windows PowerShell and paste: `Invoke-RestMethod -Method Post -Uri http://127.0.0.1:38917/api/cmd -ContentType 'application/json' -Body '{"type":"stopAll"}'`
- In the older Command Prompt (cmd) it is: `curl.exe -X POST http://127.0.0.1:38917/api/cmd -H "Content-Type: application/json" -d "{\"type\":\"stopAll\"}"`

## Phone remote

Your phone can be a button pad for TalkMix. Nothing is installed on the phone: it opens a page that TalkMix itself serves. It is off until you switch it on.

1. In TalkMix open **Devices & setup** and switch on **Use my phone as a button pad**. Windows may ask once about "Node.js JavaScript Runtime". That is TalkMix. Choose **Allow**. This lets every Node.js program on this PC accept connections on private networks, not only TalkMix.
2. On your phone, open the camera and point it at the square, or type the address and then the 6-digit code. Your phone must be on the same Wi-Fi as this PC.
3. The phone shows your pads as big buttons. Tap one to play it. **Stop all** and the music buttons (previous, play or pause, next) are at the bottom.

- The link between phone and PC is not encrypted. Anyone who can listen on that Wi-Fi can copy your phone's key and press your pads until you remove that phone in TalkMix. Use it only on a home Wi-Fi you trust, never on a work, school, hotel or cafe network.
- Switch it off when you do not need it, and before you take the PC anywhere else. Once on, it starts by itself every time TalkMix starts on a network that looks like that one (see below).
- Phone cannot open the page? Check that it is on the same Wi-Fi as the PC (not on mobile data, and not on a "guest" Wi-Fi). If it is, Windows is blocking it. In Windows Settings, under Network & internet, open your Wi-Fi and set it to "Private network". If that does not help, search Windows for "Allow an app through Windows Firewall" and tick the boxes for "Node.js JavaScript Runtime".
- A code works once, and for five minutes. **New code** makes another one. After five wrong codes in a row, pairing pauses for a minute, the next time for two, and the third time until you press **New code**. TalkMix's window says so when that happens. If it was not you, someone on your Wi-Fi is guessing codes: switch the phone remote off.
- Up to 8 phones can be paired. **Remove** next to a phone in TalkMix unpairs it; so does "Remove this phone" on the phone. The list shows when each phone was paired and when it was last used, so you can tell which ones to remove. A paired phone stays paired until it is removed.
- If the phone stops reaching TalkMix after the PC or the router was restarted, point the camera at the square again. The PC may have been given a new address, and the phone's browser treats that as a new place. The phone's old line in the list can then be removed.
- TalkMix remembers the network the PC was on when you switched the phone remote on, but only by two things: the name Windows gives the network adapter (for most PCs simply "Wi-Fi") and the address range (for example 192.168.1.x). On a network with another address range the phone remote stays closed and TalkMix says "This PC is on a different network"; switch it off and on again to use it there. TalkMix cannot tell two Wi-Fi networks apart when both use the same address range, and many routers use the same one. In a cafe or a hotel with the same range as your home, the phone remote starts by itself. So switch it off before you take the PC anywhere else.
- A paired phone can see the names of your pads, play and stop pads, stop everything, and control the music. It cannot change settings, add or delete sounds, or read anything else on the PC.
- The phone page listens on port 38918, on the PC's home-network address only, and only while the switch is on and TalkMix is running. If the PC is on more than one network, **Network** in the same place picks which one. TalkMix tries not to pick a VPN or a virtual network by itself, but it only knows the common ones by the name of their adapter. Check the address that TalkMix shows with the code. If it is not your home network, pick the right one under **Network**. A VPN can also be picked there by hand.

## Safety and privacy

- **No password.** TalkMix listens on this PC only (127.0.0.1, port 38917) and has no password. Any program running on this PC can control TalkMix completely (sounds, settings, hotkeys, and the sound of the program you chose to send). That includes programs of other people signed in to this PC, and it is how the button tools above work. TalkMix does not protect against programs you have installed. Do not run it on a PC you share with people you do not trust.
- **Websites are refused.** A web page cannot read or change anything in TalkMix, and TalkMix's page cannot be shown inside another web page.
- **Browser add-ons get a short list.** A browser add-on can read the names of your pads, which program's sound is switched on and whether sound is going out, switch "send Firefox sound" on and off, set how loud it is, play a pad, stop all sounds and open TalkMix's window. Every add-on in your browser can do those things, not only TalkMix's own. TalkMix's window shows a short note when an add-on switches Firefox sound on.
- **What add-ons may still do.** That short list holds for add-ons that have no access to TalkMix's address. An add-on that has been given access to 127.0.0.1 (as TalkMix's own add-on has) or to all websites can get round it, for example by opening TalkMix's page in a tab and working through that page. It can then do everything the window can, including seeing where your sound files are. TalkMix cannot prevent this, so only install add-ons you trust.
- **The phone remote is not encrypted.** See "Phone remote" above.
- **No internet.** TalkMix does not send anything to the internet: no updates, no statistics, no account. The only thing it opens to other devices is the phone remote, and only while you have switched that on.
- **Unsigned programs.** `TalkMix.exe` and `bin\tmhelper.exe` are small C# programs that you build from the `helper` folder. They are not signed, so Windows may warn when you start them.

More detail, and how to report a problem: [SECURITY.md](SECURITY.md).

## How it works

- `server.js` (Node.js, no packages): settings, sound library, hotkeys, and the link to the add-on. It listens on 127.0.0.1:38917 only.
- `public\`: the window. The mixing is done here with Web Audio, in a Microsoft Edge app window.
- `phone\`: the phone remote's page (`page.html`) and the rules for which network address it may use (`addr.js`). While the phone remote is switched on, a second, much smaller server listens on port 38918.
- `helper\`: the source of two small programs, built with `helper\build.cmd`. `bin\tmhelper.exe` captures the sound of one program, registers the system-wide hotkeys, and switches the Windows default microphone. `TalkMix.exe` starts the server without a terminal window.
- `firefox-addon\`: the Firefox add-on.
- `test\`: the tests.

## Tests

The tests need Node.js 22 or newer. Run them one at a time, from the TalkMix folder, with TalkMix closed. Hidden browsers are used; no window shows. A test that finds its port in use stops and says so.

Touch nothing of yours (own ports, a throwaway data folder, no sound):

- `node test\qr-test.js`: the square code for the phone's camera. Starts nothing.
- `node test\sleep-test.js`: the server keeps running while its window is only disconnected.
- `node test\defmic-guard-test.js`: the default-microphone guard, with a stand-in for the helper whose "Windows" is a file.
- `node test\gate-test.js`: who may ask TalkMix for what (its own window, a program on this PC, a browser add-on, a web page), with the same stand-in.
- `node test\phone-test.js`: the phone remote and the commands for button tools, on 127.0.0.1 only. Needs Edge or Brave, used hidden as the phone.

`npm test` runs these five, one after the other.

The tests below use the built helper: run `helper\build.cmd` first.

Touch the PC a little:

- `node test\e2e.js`: the whole app in a hidden browser with a fake microphone. It presses the F24 key system-wide and plays a very quiet 2-second tone on your speakers (set `TALKMIX_TEST_TONE_HZ=18500` for a tone nobody can hear). On a locked PC the key press cannot arrive, so that step is skipped and the test says so.
- `node test\tap-test.js`: the capture of one program's sound on its own. Plays a very quiet 2-second tone.
- `node test\addon-test.js`: the add-on in a separate hidden Firefox with a throwaway profile. It uses TalkMix's own port, so TalkMix must be closed; the test stops by itself if TalkMix is running.

Use your real devices. Never run these during a call:

- `node test\defmic-test.js`: changes the Windows default microphone for a few seconds and puts it back. Needs VB-CABLE.
- `node test\cable-test.js`: makes the cable the Windows default microphone for a few seconds and sends a tone into it. Needs VB-CABLE.
- `node test\live-check.js`: drives the TalkMix that is running, and plays your own first pad and a song.

`test\shot.js` is not a test: it takes a picture of the window with made-up sounds.

## Removing TalkMix

1. Close TalkMix.
2. Delete its folder, and delete `%APPDATA%\TalkMix`.
3. If you allowed the phone remote: search Windows for "Allow an app through Windows Firewall" and remove the "Node.js JavaScript Runtime" lines, unless another program of yours needs them.
4. If you loaded the add-on, remove it in Firefox under Add-ons and themes.
5. Uninstall VB-CABLE if you no longer want it.

## Credits and licence

- The code was written with the help of an AI coding assistant.
- Credits and names that belong to others: [CREDITS.md](CREDITS.md). TalkMix is not connected with or approved by the maker of any product named here.
- Changes: [CHANGELOG.md](CHANGELOG.md).
- Licence: GNU General Public License, version 3 (GPL-3.0-only). The full text is in [LICENSE](LICENSE). Copyright (C) 2026 the TalkMix authors. TalkMix is free software: you may use, share and change it under the terms of that licence. It comes with no warranty of any kind.
