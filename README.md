# TalkMix

A soundboard for Windows. It mixes sound pads, a music player and the sound of one program (Firefox, for example) with your voice, and sends the mix out as your microphone. For each source you choose how loud the other side hears it ("They hear") and how loud you hear it yourself ("You hear").

## State of the project

Early preview. Please read this before you try it.

- Built and tried on one PC only: Windows 11, in English, with Microsoft Edge and Node.js 24.
- There are three ways to get TalkMix. The easy one is the installer (see "Install"). The same TalkMix also comes as a zip that you unpack and start (see "Ready-made download"). The third is this source: you build two small helper programs yourself (one command, see "Build and start") and start TalkMix from its folder.
- The programs are not signed, so Windows may warn when you start them. If "Smart App Control" is switched on in Windows 11, Windows may refuse to start programs that were built on your own PC. This was not tried.
- The installer is new. So far it was tried without its window only: on one PC in throwaway folders, and on a second PC (Windows 10) in the usual folder, with the Start menu entry, the Desktop shortcut and the entry in the list of installed apps. There it installed, updated from 0.1.1 to 0.1.2 and uninstalled, and the installed TalkMix was started without its window. The pages of the setup window were drawn to pictures and looked at. Not tried when this was written: a person using the window, "Start TalkMix now", clicking the shortcuts, and what Windows says about a downloaded setup.
- Not proven yet: the ready-made download in real use on a second PC (an earlier one, version 0.1.1, was unpacked and started there once, without the window, the virtual cable or a call), building from a downloaded zip on a second PC, hotkeys inside a full-screen game, Windows 10, Windows in other languages, and the Windows Firewall question on a second PC.
- None of the button tools named below has been tried with TalkMix yet.
- The starter sounds and songs were checked by numbers only (length, level, pitch). Nobody had listened to them when this was written.
- TalkMix changes the Windows default microphone while it is open. Read "What TalkMix changes on your PC" first.

## What you need

- Windows 10 or 11, 64-bit. (Only Windows 11 was tried.) Sending the sound of one program needs Windows 10 version 2004 or newer.
- Node.js 22 or newer, but only when you build TalkMix yourself. The installer and the ready-made download bring their own copy of Node.js. To build it yourself, get the Windows Installer (the version marked LTS) from nodejs.org and install it with the choices it suggests. TalkMix needs no extra packages.
- Microsoft Edge, which comes with Windows. TalkMix's window is an Edge window. If Edge is missing, TalkMix looks for Chrome and then Brave. If it finds none of them, the page opens in your default browser, where sending into the cable may not work.
- VB-CABLE, a virtual audio cable. It is donationware by VB-Audio, from https://vb-audio.com/Cable/, and a separate program that is not part of TalkMix. Installing it needs administrator rights and a restart. "First sound in Discord" below says how.
- Optional: Firefox 115 or newer for the add-on, and a phone on the same Wi-Fi for the phone remote.

## Install

The easy way. It is one file, `TalkMix-<version>-setup.exe`, on the project's page on GitHub, under **Releases**.

1. Double-click it. Windows will probably show a blue box that says "Windows protected your PC", because the setup is not signed. Click **More info** and then **Run anyway**, but only for a file you got from someone you trust. "Smart App Control" in Windows 11 may block it, with nothing to click. Neither was tried with a downloaded setup. If your Downloads folder is full of other files, move the setup to a new, empty folder first: a program that starts in a folder with files from elsewhere can be made to load one of them.
2. Choose the folder, or leave it as it is, and click **Install**. TalkMix is installed for you only. No administrator rights are needed, and there is no need to choose "Run as administrator".
3. The last page can start TalkMix. It also has a button that opens the page of VB-CABLE. The setup does not contain VB-CABLE and does not download or install it, see "First sound in Discord".

**Is it the right file?** The release page gives the SHA-256 of the setup, a long number that changes when a single byte of the file changes. To see the one of your file, open Windows PowerShell, type `Get-FileHash` and a space, drag the file into that window and press Enter. Capital and small letters do not matter. If the two are not the same, do not run the file. If they are the same, you have the file that the page describes. That does not say that the file is safe.

What it puts on your PC:

- **TalkMix and its own copy of Node.js**, the same files as in the zip, in `%LOCALAPPDATA%\Programs\TalkMix`, or in the folder you chose. `uninstall.exe` and `installed-files.txt` are there too.
- **A Start menu entry and a Desktop shortcut.** You can switch both off.
- **TalkMix in the list of installed apps** in Windows Settings, for you only.
- Your sounds and settings are kept apart from all this, in `%APPDATA%\TalkMix`. The setup does not touch them.

**A new version.** Close TalkMix, wait ten seconds and run the new setup. The new files are first unpacked next to the old folder and take its place only when they are complete, so if the update fails you still have the version you had. Files of your own in the TalkMix folder are kept. If the new version needs the name of one of them, yours gets ".kept" after its name. Changes you made to TalkMix's own files are lost. While TalkMix is open the setup asks you to close it. It never ends TalkMix by force, because that can leave the Windows default microphone changed.

**If something is missing or broken**, for example because an antivirus program removed a file, run the setup again for the same folder. It puts TalkMix's files back and makes its list of installed files again if that was lost. Your sounds and settings stay.

**From the zip to the installer.** Close the TalkMix from the zip first. The installed one finds the same sounds and settings. Then you can delete the unpacked folder.

**Without a window.** `TalkMix-<version>-setup.exe --quiet` installs or updates, and `uninstall.exe --quiet` in the TalkMix folder removes. It never asks anything and never deletes your sounds and settings.

| Option | What it does |
| --- | --- |
| `--quiet` | no window; the exit code says how it went |
| `--folder <folder>` | another folder than the usual one, as a full path |
| `--no-shortcuts` | leaves the Start menu and the Desktop alone |
| `--no-registry` | leaves the list of installed apps alone |
| `--uninstall` | removes TalkMix instead of installing it |
| `--log <file>` | adds what was done to a text file |

Exit codes: 0 done; 1 failed, and an earlier version is unchanged (only if the log says that it could not be put back, run the setup again: it then puts it back); 2 the command was not understood, or the log file cannot be written; 3 TalkMix is open, or something else is using its folder; 4 the folder cannot be used, or, when removing, holds no TalkMix that the setup installed; 5 not enough free space; 6 the setup file is damaged; 7 closed without doing anything; 8 done, except for something that the log names. A Command Prompt does not wait for the setup by itself: use `start /wait`.

**Making the setup yourself.** Do it in this order, in a terminal in the TalkMix folder:

1. Raise the version in `package.json`, and write it in `CHANGELOG.md`. The setup shows people the `START HERE.txt` that is in the zip, so an old zip gives them an old guide.
2. If `TalkMix.exe` or `bin\tmhelper.exe` is older than its source, run `helper\build.cmd`.
3. Make the zip: `node helper\pack.js --out dist --node-licence <Node's licence file>` (see "Ready-made download").
4. Make the setup from it: `node helper\make-setup.js --zip dist\TalkMix-<version>-windows.zip --out dist`. After every new zip, do this again.

Step 4 builds `helper\setup.cs` with the C# compiler that comes with Windows, puts the zip inside as it is, and prints the size and the SHA-256 of the setup. It refuses a zip whose version is not the one in `package.json`, and says so when the guide in the zip is not the one in the source folder. The SHA-256 is another one after every build, also from the same zip, so publish the one of the very file you upload.

People meet the Windows warning before they can read any file of TalkMix. So put a text like this next to the download:

> **Before you start the setup.** The setup is not signed, so Windows will probably show a blue box: "Windows protected your PC". It does not mean that Windows found something bad. Click **More info** and then **Run anyway**, but only if you trust the place you got this file from. If Windows or an antivirus program blocks the file, stop there and tell us.
>
> SHA-256 of `TalkMix-<version>-setup.exe`: `<the number>`. To compare it, open Windows PowerShell, type `Get-FileHash` and a space, drag the file into the window and press Enter. If it is not the same, do not run the file.
>
> To be heard in calls you also need VB-CABLE, a separate program from https://vb-audio.com/Cable/. It is not in the setup.

## Ready-made download

If you do not want an installer: the ready-made download is for trying TalkMix without building anything and without installing Node.js. It is one zip file, `TalkMix-<version>-windows.zip`.

- **What is in it.** The whole source (every file of this folder), the two built programs `TalkMix.exe` and `bin\tmhelper.exe`, and a folder `node` with a copy of Node.js.
- **Node.js comes with it.** `TalkMix.exe` uses the Node.js in the folder `node` next to it. When there is no such folder, or the Node.js in it cannot be started, it looks for a Node.js that is installed on the PC. `node\node.exe` is the unchanged program from nodejs.org. `node\VERSION.txt` says which version it is, and `node\LICENSE` is its licence. Node.js is a separate program and not part of TalkMix.
- **VB-CABLE is still needed.** It is never in the zip. You install it yourself, see "First sound in Discord".
- **How to use it.** Right-click the zip and choose **Extract All**. Put the folder in a normal place, such as Documents or the Desktop, and not in Program Files. Then double-click `TalkMix.exe`. Do not start it from inside the zip. `START HERE.txt` in the folder is a short guide for someone who has never seen TalkMix.
- **The Windows warning.** The two programs are not signed. The first time you start `TalkMix.exe`, Windows will probably show a blue box that says "Windows protected your PC". Click **More info** and then **Run anyway**. Only do that for a copy you got from someone you trust. If "Smart App Control" is switched on in Windows 11, Windows may refuse to start it at all. That was not tried.
- **Where to get it.** On the project's page on GitHub, under **Releases**. Or you make it yourself, the steps are just below.
- **Sending it to someone.** The zip is about 34 MB and holds programs. Many mail services refuse a file like that. A sharing link or a USB stick works better. Send only the zip.
- **Tried so far.** On a second PC the zip of version 0.1.1 was unpacked and `TalkMix.exe` was started once, with no Node.js to be found on that PC except the one in the zip. The starter sounds were there. Not tried there: the window, the virtual cable, a call and the Windows warning.

To make the zip yourself:

1. Build the two programs, see "Build and start".
2. Get the licence text of Node.js: the file `LICENSE` from the Node.js source of the same version as your Node.js (`node --version` shows it; the source is at github.com/nodejs/node). Save it anywhere.
3. In a terminal in the TalkMix folder, run `node helper\pack.js --out dist --node-licence <the file you saved>`.

The script copies every file of this folder, the two built programs and the Node.js that runs it into `dist\TalkMix-<version>`, and zips that folder with the `tar.exe` that comes with Windows. It leaves out data files, logs, pictures, sounds, every program other than the two it needs, and an earlier download that was unpacked in the folder. At the end it prints where the zip is, its size and its SHA-256, every file it packed and everything it left out. Read that list before you send the zip to anyone: a note or another file of yours that lies in the folder is packed too.

Use a folder of its own for `--out`, such as `dist`. A zip and a folder from an earlier run are replaced only at the very end, when the new ones are complete.

It refuses, and says why, when a built program is missing or older than its source, when the licence text is missing, when `node.exe` does not carry a valid signature of the OpenJS Foundation (which signs Node.js), when `--out` is a folder of the source that holds other files, or when it finds the name of your user folder, your sign-in name or the name of your PC in a file. `--node <path to node.exe>` packs another Node.js than the one that runs the script.

The script cannot tell which version of Node.js a licence text belongs to. It only checks that the file starts like Node's licence. Make sure yourself that you give it the file of the right version.

## Build and start

1. Download this folder as a zip file from the repository page. Right-click the zip and choose **Extract All**. Do not start anything from inside the zip: the files must sit together in a normal folder.
2. Open the `helper` folder and double-click `build.cmd`. If Windows asks whether you really want to run it, choose **Run** (or **More info** and then **Run anyway**). A black window opens for a few seconds. It builds `TalkMix.exe` and `bin\tmhelper.exe` with the C# compiler that comes with Windows; nothing else has to be installed for this. When it says "Done. TalkMix.exe is ready.", press a key to close it. If it says something else, it tells you what to check. You only do this once.
3. Double-click `TalkMix.exe`. The first time, click **Allow** when the window asks for the microphone.

Closing the window quits TalkMix a few seconds later.

`node server.js` in a terminal starts it too (in the ready-made download, where Node.js is not installed: `node\node.exe server.js`). Without `bin\tmhelper.exe` the window still works, but there are no hotkeys, no program sound, and the Windows default microphone is left alone.

If `TalkMix.exe` shows a message instead of the window:

- "TalkMix could not start, because it could not start Node.js": in the ready-made download, the folder `node` is missing or damaged. Unpack the whole zip again. If you used the installer, run it again. (That is the answer to the messages below too, wherever they talk about the zip.) In a copy you built yourself, Node.js is not installed or `node` is not found. Install it from nodejs.org (see "What you need") and try again.
- "Another program on this PC is already using port 38917": close that program and try again. If you do not know which program it is, restart the PC.
- "TalkMix cannot start, because its other files are not next to TalkMix.exe (server.js is missing)": TalkMix.exe was started from inside the zip, or the files were separated. Unpack the whole zip first. Keep `TalkMix.exe`, `server.js`, `public`, `phone`, `starter` and `bin` in one folder (and `node`, in the ready-made download).
- "TalkMix was started from inside the zip file" or "This TalkMix folder is not complete": the same answer. Unpack the whole zip into a normal folder and start `TalkMix.exe` there.
- "TalkMix stopped as soon as it started": tell the person who gave you TalkMix, with the number in the message. If the message also says that the Node.js in the folder `node` could not be started, unpack the whole zip again into a new folder.

## The starter sounds

The first time TalkMix starts, it adds a small starter set, so that the pads and the music list are not empty: 8 short sounds on the pads (Ding, Wrong, Ta-da, Ba-dum tss, Air horn, Sad trombone, Boing and Laser) and 3 songs in Music (Button Parade, Lamplight Drift and Lobby Lemonade).

- **Made by code.** No sound file comes with TalkMix for them. The code in the `starter` folder works them out on your PC, so the first start takes a moment longer (about a second on the PC TalkMix was built on). Nothing is downloaded. After that they are ordinary sound files in `%APPDATA%\TalkMix\library`, about 21 MB together.
- **The first time only.** "The first time" means that TalkMix finds no settings file in `%APPDATA%\TalkMix`. A deck that already exists is never changed when TalkMix starts.
- **Removing one.** Remove a starter sound like any other: the pencil on the pad and then **Remove pad**, or the cross next to a song. TalkMix asks first. Its file is deleted too.
- **Getting them back.** Open **Devices & setup** and press **Add the starter sounds**. The ones that are missing come back, at the end of the list. One that is still there is not added a second time, also when you gave it another name or colour. If a starter sound is still in the list but its file was lost, the button gives it its sound back. The same button is offered wherever the pads or the music list are empty.
- **Where they come from.** The TalkMix authors wrote them as code. There are no samples and no recordings in them, and the songs are not based on existing tunes. More in [CREDITS.md](CREDITS.md).
- **Not listened to yet.** They were checked by numbers only (length, level, pitch). When this was written, nobody had heard them.

## First sound in Discord

Windows has no built-in way for a program to pretend to be a microphone. TalkMix sends its mix into a virtual cable, and Discord or your game listens to the other end of that cable.

1. Install VB-CABLE: download the zip from https://vb-audio.com/Cable/ and extract it (right-click, **Extract All**). In the extracted folder, right-click `VBCABLE_Setup_x64.exe` and choose **Run as administrator**. Windows asks whether the program may make changes: choose **Yes**. Install the driver. Then restart the PC. It adds "CABLE Input" and "CABLE Output".
2. After the restart, open Windows Settings > System > Sound. Make sure Output is your speakers or headphones and Input is your real microphone. Installing the cable can change both, and then you hear nothing.
3. Start TalkMix. It finds "CABLE Input" by itself. The chips at the top get green dots: one says "Mic: " and the name of your microphone, one starts with "Sending to: CABLE Input", and one says "Windows microphone: TalkMix".
4. The pads already hold the starter sounds. To add your own, press **Add sounds** and pick a sound file (mp3, wav, ogg, m4a, flac or opus), or drop files onto the pads.
5. In Discord, click the gear next to your name and open Voice & Video. Leave the input device on "Default". That is the easy way: Discord then hears TalkMix while TalkMix is open, and your normal microphone when it is closed. Only set it to **CABLE Output** if "Default" does not work.
6. In the same place, switch off Noise Suppression (Krisp), Echo Cancellation and Automatic Gain Control, and switch off "Automatically determine input sensitivity" with the slider all the way to the left. Otherwise Discord filters the pads and music out. If Discord shows a choice called "Input Profile", you can pick "Studio" there instead of the three switches. Other voice apps have the same kind of settings.
7. Click a pad.

These Discord settings stay as you set them, also when TalkMix is closed. Your microphone is then always open in Discord calls, and Discord does not clean up its sound. To have Discord as it was, switch them back on. If you chose "CABLE Output" there, nobody in a call hears you while TalkMix is closed, until you set the input device back to "Default" or to your microphone.

Use headphones if you can. With loudspeakers, your microphone also picks up what the others say and what the pads play, and with echo cancellation switched off the others may hear themselves.

If the other side hears nothing, press **Not heard?** in TalkMix. It shows what TalkMix sees and what to check. **Hear what they hear** records five seconds of what is being sent and plays it back to you only.

On a PC without the cable, pads and music play for you only and nothing is sent.

Do not make "CABLE Output" the microphone inside TalkMix, and do not make "CABLE Input" your Windows default speaker: sound would loop or vanish. (Step 2 above shows where Windows keeps that setting.)

TalkMix looks for the cable and for your microphone by their English names ("CABLE Input", "Default - ", "Hands-Free"). On Windows in another language you may have to pick the devices by hand under **Devices & setup**.

## What TalkMix changes on your PC

- **The Windows default microphone.** While TalkMix is open and sending into the virtual cable, it makes "CABLE Output" the Windows default microphone, and takes it back if Windows or you change it. Every app left on "Default" then hears the mix, work calls too. When you close TalkMix it puts your old microphone back. You can switch this off under **Devices & setup**. If the PC loses power or TalkMix is ended by force, "CABLE Output" can stay the default and every app hears silence: start TalkMix once and close it, or choose your microphone again in Windows Settings > System > Sound > Input. This uses a part of Windows that Microsoft does not document, so a Windows update could stop it working.
- **Hotkeys.** Hotkeys are system-wide: while TalkMix is running, a key you give to a pad is taken away from every other program and game. They are released when TalkMix closes.
- **Your microphone.** TalkMix keeps your microphone open for as long as its window is open. Your voice is mixed on this PC and goes only to the device the mix is sent to, normally the virtual cable. TalkMix does not save it to disk. ("Hear what they hear" keeps five seconds in memory, plays them back to you and drops them.)
- **A folder.** TalkMix keeps everything in `%APPDATA%\TalkMix`: your settings, copies of the sounds you added, the starter sounds, and the profile of its Edge window.
- **The window.** TalkMix's window is Microsoft Edge running with its own separate profile, kept in `%APPDATA%\TalkMix\window-profile`. Your normal Edge, its history and its passwords are not used. Edge itself may still contact Microsoft from that profile, as Edge always does. In Task Manager you see Node.js, tmhelper and a Microsoft Edge window.
- **Two ports.** TalkMix listens on port 38917, on this PC only. The phone remote, when you switch it on, listens on port 38918 on your home network.
- **Nothing else.** TalkMix installs no driver and no service, and does not start with Windows. VB-CABLE is a driver, and you install and remove that yourself.

## The window

- **Mute my mic** (top left, always in sight): switches your own voice off for the people who hear you, and on again. It is red while you are muted. Pads and music still go out.
- **Who hears what**: one row per source. "They hear" is the level in your outgoing microphone, "You hear" is the level in your own headphones.
- **Sound pads**: click to play, right-click to stop, pencil to edit (name, colour, volume, hotkey). Drag a pad onto another to move it. The search box finds a pad by part of its name.
- **Hotkeys**: letters, digits and other typing keys need Ctrl, Alt or Win beside them. F keys (F1 to F24) and the numpad can be used alone.
- **Music**: a playlist with seek, shuffle and repeat.
- **Program sound**: the last row in "Who hears what". It is named after the program (Firefox at first) and has a switch. When switched on, everything that program plays goes into your outgoing mix. Firefox is the default; Chrome, Brave, Spotify or VLC can be picked under **Devices & setup**. You keep hearing it as normal. It is off again every time TalkMix starts.
- **Devices & setup**: pick microphone and devices, set a "Stop all" hotkey, switch on the phone remote, and add the starter sounds again.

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
| Music: play one song from its start, by its id | `{"type":"music","action":"play","id":"<song id>"}` |

- The pencil on a pad opens its settings. **Copy** there gives this text ready to paste, with the pad's name filled in (if two pads share a name, it uses the pad's id instead, so the right one plays).
- The name must be the whole name; capitals do not matter. If two pads have the same name, the first one plays. Give only one of `name`, `slot` and `id`.
- A pad's id changes when you remove the sound and add it again, so the name is usually the better choice. All ids are listed at `http://127.0.0.1:38917/api/state`.
- This only works from the same PC, and the address must be typed with `127.0.0.1`. The PC's name or its network address will not work. For a phone, see "Phone remote" below.
- The reply is `{"ok":true,"engines":1}` when TalkMix's window got the command. When the window is not open the reply has status 409 and says `{"ok":false,"error":"TalkMix's window is not open, so nothing was played."}`. A pad that does not exist gives status 404 and `{"error":"no such pad"}`, a song that does not exist gives status 404 and `{"error":"no such song"}`; anything else TalkMix does not understand gives status 400.
- To try it by hand, open Windows PowerShell and paste: `Invoke-RestMethod -Method Post -Uri http://127.0.0.1:38917/api/cmd -ContentType 'application/json' -Body '{"type":"stopAll"}'`
- In the older Command Prompt (cmd) it is: `curl.exe -X POST http://127.0.0.1:38917/api/cmd -H "Content-Type: application/json" -d "{\"type\":\"stopAll\"}"`

## Phone remote

Your phone can be a button pad for TalkMix. Nothing is installed on the phone: it opens a page that TalkMix itself serves. It is off until you switch it on.

1. In TalkMix open **Devices & setup** and switch on **Use my phone as a button pad**. Windows may ask once about "Node.js JavaScript Runtime". That is TalkMix. Choose **Allow**. If Windows shows boxes for kinds of network, tick private networks only. When Node.js is installed on the PC, this lets every Node.js program on this PC accept connections on private networks, not only TalkMix. With the installer or the ready-made download, the question is about the copy of Node.js in TalkMix's own folder.
2. On your phone, open the camera and point it at the square, or type the address and then the 6-digit code. Your phone must be on the same Wi-Fi as this PC.
3. The phone shows two tabs at the bottom: **Pads** and **Music**. Pads shows your pads as big buttons: tap one to play it. Music shows your songs: tap one to play it from its start. **Stop all** and the music buttons (previous, play or pause, next) are on both tabs, just above the tabs. **Stop all** stops every pad. It does not stop the music: use play or pause for that.

- **Pads.** A search box and one button per pad. A line above the bar shows the song that is loaded and its time; tap it to open Music. With no song loaded it says "Nothing playing".
- **Music.** The song that is loaded is marked with "playing" or "paused". The panel shows its name, its time and a progress line (the line only shows: you cannot drag it), **Shuffle** and **Repeat**, and "They hear" and "You hear" for the music, each with a minus and a plus button. One tap takes a level to the next ten: 57 goes up to 60, or down to 50. The number is the one the PC shows. From the phone a level never goes above 100. A song whose file is missing is dimmed, and a tap on it says "That song's file is missing." With 9 songs or more there is a search box.
- On a screen under 700 px high (a small phone, or any phone held sideways) the panel is at the top of the Music tab and scrolls away with the list, and the two levels are folded away: tap **Loudness** to show them. While you search the songs there, the panel makes room for what is found.
- Play or pause shows what a tap will do. With no song loaded it starts the first song.
- The phone asks TalkMix what to show every 4 seconds while the page is on screen, and right after every tap. In between it counts the song's time itself. So a change made at the PC can take up to 4 seconds to show on the phone. If an answer does not come, or TalkMix's window is closed, the time and the progress line are hidden until the next answer, and the play or pause sign and the mark on the song go pale.
- Every tap flashes at once and, where the phone allows it, buzzes for a moment. That is before TalkMix has answered. If TalkMix refuses the tap, or no answer comes, the button then shakes and a line at the top of the page says why.
- On a phone held sideways (any screen under 480 px high) there is less room. The tabs, play or pause and **Stop all** then share one row, previous and next are in the Music tab, the line with the song is left out, and "Full screen" and "Remove this phone" are at the end of the Music tab.
- The phone's screen switches off after a while, as with any web page. If that gets in the way, set a longer screen timeout in the phone's settings. The page comes back on the tab you had open, also after it was loaded again. A new browser tab opens on Pads.
- "Remove this phone" is at the top right of the page. It asks twice. A second tap within half a second of the first is not counted, so a double tap does not remove the phone.
- **Full screen**, beside the title, hides the browser's address bar (see "Put it on your Home screen" below).

- The link between phone and PC is not encrypted. Anyone who can listen on that Wi-Fi can read what your phone is shown (the names of your pads and songs, which song is playing, the two music levels). They can also copy your phone's key, and then do everything your phone can until you remove that phone in TalkMix: press your pads, start songs, switch Shuffle and Repeat, and turn the music up to 100 or down to 0. Use it only on a home Wi-Fi you trust, never on a work, school, hotel or cafe network.
- Switch it off when you do not need it, and before you take the PC anywhere else. Once on, it starts by itself every time TalkMix starts on a network that looks like that one (see below).
- Phone cannot open the page? Check that it is on the same Wi-Fi as the PC (not on mobile data, and not on a "guest" Wi-Fi). Switch mobile data off on the phone, and switch off a VPN on the phone: with either of them the phone can say that the site cannot be reached. If all that is right, Windows is blocking it. In Windows Settings, under Network & internet, open your Wi-Fi and set it to "Private network". If that does not help, search Windows for "Allow an app through Windows Firewall" and tick the boxes for "Node.js JavaScript Runtime".
- A code works once, and for five minutes. **New code** makes another one. After five wrong codes in a row, pairing pauses for a minute, the next time for two, and the third time until you press **New code**. TalkMix's window says so when that happens. If it was not you, someone on your Wi-Fi is guessing codes: switch the phone remote off.
- Up to 8 phones can be paired. **Remove** next to a phone in TalkMix unpairs it; so does "Remove this phone" on the phone. The list shows when each phone was paired and when it was last used, so you can tell which ones to remove. A paired phone stays paired until it is removed. A phone that was paired more than once (in two browsers, or in its browser and from the Home screen) has one line for each time. "Remove this phone" unpairs only the one it was tapped in; to remove the phone for good, remove all of its lines in TalkMix.
- If the phone stops reaching TalkMix after the PC or the router was restarted, point the camera at the square again. The PC may have been given a new address, and the phone's browser treats that as a new place. Then remove the phone's old line in the list: its old key works until you do. An icon on the Home screen has to be made again too (see "Put it on your Home screen" below).
- TalkMix remembers the network the PC was on when you switched the phone remote on, but only by two things: the name Windows gives the network adapter (for most PCs simply "Wi-Fi") and the address range (for example 192.168.1.x). On a network with another address range the phone remote stays closed and TalkMix says "This PC is on a different network"; switch it off and on again to use it there. TalkMix cannot tell two Wi-Fi networks apart when both use the same address range, and many routers use the same one. In a cafe or a hotel with the same range as your home, the phone remote starts by itself. So switch it off before you take the PC anywhere else.
- What a paired phone can see: the names and colours of your pads, the names of your songs and which of them had lost their file when TalkMix last looked, which song is loaded, whether it is paused and how far in it is, the two music levels ("They hear" and "You hear" for the music), whether Shuffle and Repeat are on, and whether TalkMix's window is open. It is never told a file name or a path.
- What a paired phone can do: play a pad, stop a pad, stop all pads at once ("Stop all"; it does not stop the music), play or pause the music, go to the next or the previous song, and start a song it picks. It can change four settings: Shuffle, Repeat, and the two music levels. A level goes to the next ten at a time and never goes above 100 from a phone. A level you set higher at the PC stays until a phone turns it down. All phones together can make 10 such changes in 2 seconds. One phone can use up all ten; the other phones are then refused until it stops. If a phone does that, remove it. There is no such limit on pressing pads and starting songs.
- What a paired phone cannot do: change any other setting (your voice, the pads' levels, program sound, devices, hotkeys, the phone remote), jump to a place inside a song, add, delete, rename or move sounds, or read anything else on the PC.
- The phone's page as it is now, with its two tabs, the Home screen icon and **Full screen**, was not tried with a real phone. (Pairing with the camera worked with one Android phone. That was with the page before this one.) The page was tried in a hidden browser on this PC, set to four screen sizes (320x568, 384x854, 412x915 and 854x384, and 360x640 for the search), with a stand-in for TalkMix's window, and once at one size with TalkMix's real page as the window, hidden and muted. Not tried at all: the buzz on a tap, a screen reader, a pull down on a real touch screen, the on-screen keyboard (so nobody has seen whether what a search finds stays clear of it), and an iPhone.
- The phone page listens on port 38918, on the PC's home-network address only, and only while the switch is on and TalkMix is running. If the PC is on more than one network, **Network** in the same place picks which one. TalkMix tries not to pick a VPN or a virtual network by itself, but it only knows the common ones by the name of their adapter. Check the address that TalkMix shows with the code. If it is not your home network, pick the right one under **Network**. A VPN can also be picked there by hand.

**Put it on your Home screen**

- Once the phone is paired, the page shows a short hint above the pads, until you tap **Got it**. In Chrome, open the menu and tap "Add to Home screen". In Samsung Internet, open the menu and look for "Home screen"; it may be under "Add page to". The names of these menus were not checked on a phone and may differ on yours. Do it in the browser you paired in: that browser keeps the phone's key.
- You should then get a TalkMix icon (a white microphone on blue) with the name TalkMix. Android may put a small mark of the browser on its corner. While TalkMix is open on your PC, a tap on the icon opens the page straight on your pads, with no code to type.
- If a tap on the icon shows your browser's own error page (such as "This site can't be reached") and not TalkMix: TalkMix is not open on the PC, the PC is off or asleep, the phone is on another Wi-Fi, or the PC has a new address. TalkMix cannot show anything of its own then: the phone keeps no copy of the page.
- What to expect in Chrome: a shortcut. It opens the page as an ordinary Chrome tab, with the address bar. Chrome only makes a full-screen app of a page that comes over an encrypted link (https), and the phone remote's link is not encrypted. This is what Chrome's own code and documents say; it was not tried on a phone.
- **Full screen** hides that address bar. It is a button beside the title, in any browser that can do it. Tap it each time you open the page: a browser does not let a page do this by itself. Leave full screen the way your phone does it for other pages. Loading the page again, also with **Reload**, leaves it too. After full screen was used, the hint about the Home screen stays away until the page is loaded again. On a phone held sideways the button is at the end of the Music tab, so it is easier to tap it before you turn the phone. The button is not there when the page runs as an app. If the phone refuses, the page says "This phone did not allow full screen." This was tried in a hidden browser on this PC, not on a phone.
- What Samsung Internet does with such a page is not written down anywhere current. It may open TalkMix without the address bar, or as a tab. Try it on your phone.
- The page is made for both. Without a browser bar it needs no Back and no Reload button of the browser: the banner that says TalkMix cannot be reached has its own **Reload**, which loads the page again only if TalkMix answers. That banner lies over the title line, so the pads do not move when it comes or goes. While it is shown, "Full screen" and "Remove this phone" are under it. The page keeps clear of the notch and of the gesture bar at the bottom, and a long press on a pad does not mark text or open a menu.
- If TalkMix on the Home screen asks for the code again: some phones keep the Home screen's page apart from the browser, with a memory of its own (an iPhone is expected to; this was not tried). Type the code once there. TalkMix on the PC then lists it as one more phone, with "(Home screen)" after its name. That phone now has two lines in TalkMix and two keys. To remove it for good, remove both lines. "Remove this phone" on the phone only unpairs the one it was tapped in: the browser, or the app on the Home screen.
- If the PC gets a new address, the icon still points at the old one, and a tap on it shows the browser's error page. A page that was still open says "Cannot reach TalkMix". Open TalkMix on the PC and look at the address under "Phone remote". If it changed: point the camera at the square again, put the page on the Home screen again, delete the old icon, and remove the phone's old line in TalkMix. Its old key works until you do. To make this rare, give the PC a fixed address in your router (often called "DHCP reservation" or "static lease").
- TalkMix makes the icon by code when the phone remote starts. No picture file comes with it.
- None of this was tried on a real phone. Not known until it is: whether the icon and the name show as meant, what the menus are called, whether Samsung Internet opens it full screen, whether an iPhone does, how the page sits around the notch and the gesture bar of a real phone, whether a long press on a pad really opens no menu, how **Reload** works under a thumb, and whether **Full screen** hides the address bar and how it is left. It was tried in a hidden browser on this PC, which was also started as an app window (no browser bar) and told to pretend a notch and a gesture bar. The long press and the taps on **Reload** were made-up presses in that browser.

## Safety and privacy

- **No password.** TalkMix listens on this PC only (127.0.0.1, port 38917) and has no password. Any program running on this PC can control TalkMix completely (sounds, settings, hotkeys, and the sound of the program you chose to send). That includes programs of other people signed in to this PC, and it is how the button tools above work. TalkMix does not protect against programs you have installed. Do not run it on a PC you share with people you do not trust.
- **Websites are refused.** A web page cannot read or change anything in TalkMix, and TalkMix's page cannot be shown inside another web page.
- **Browser add-ons get a short list.** A browser add-on can read the names of your pads, which program's sound is switched on and whether sound is going out, switch "send Firefox sound" on and off, set how loud it is, play a pad, stop all sounds and open TalkMix's window. Every add-on in your browser can do those things, not only TalkMix's own. TalkMix's window shows a short note when an add-on switches Firefox sound on.
- **What add-ons may still do.** That short list holds for add-ons that have no access to TalkMix's address. An add-on that has been given access to 127.0.0.1 (as TalkMix's own add-on has) or to all websites can get round it, for example by opening TalkMix's page in a tab and working through that page. It can then do everything the window can, including seeing where your sound files are. TalkMix cannot prevent this, so only install add-ons you trust.
- **The phone remote is not encrypted.** See "Phone remote" above.
- **No internet.** TalkMix does not send anything to the internet: no updates, no statistics, no account. The only thing it opens to other devices is the phone remote, and only while you have switched that on.
- **Unsigned programs.** `TalkMix.exe` and `bin\tmhelper.exe` are small C# programs built from the `helper` folder, by you or by whoever made your ready-made download. The setup and `uninstall.exe` are built from there as well. None of them is signed, so Windows may warn when you start one, and Windows cannot tell you who made them. Use a setup or a ready-made download only when you trust the person you got it from.

More detail, and how to report a problem: [SECURITY.md](SECURITY.md).

## How it works

- `server.js` (Node.js, no packages): settings, sound library, hotkeys, and the link to the add-on. It listens on 127.0.0.1:38917 only.
- `public\`: the window. The mixing is done here with Web Audio, in a Microsoft Edge app window.
- `phone\`: the phone remote's page (`page.html`), the rules for which network address it may use (`addr.js`), and what a phone's Home screen asks for: the app's name and its icon, drawn by code (`home.js`). While the phone remote is switched on, a second, much smaller server listens on port 38918.
- `helper\`: the source of two small programs, built with `helper\build.cmd`. `bin\tmhelper.exe` captures the sound of one program, registers the system-wide hotkeys, and switches the Windows default microphone. `TalkMix.exe` starts the server without a terminal window, with the Node.js in the folder `node` next to it when there is one. `helper\pack.js` makes the ready-made download, and `helper\make-setup.js` makes the installer from it and from `helper\setup.cs`.
- `firefox-addon\`: the Firefox add-on.
- `starter\`: the code that makes the starter sounds and songs. There are no sound files in it. TalkMix needs this folder next to `server.js` to add them.
- `test\`: the tests.

## Tests

The tests need Node.js 22 or newer. Run them one at a time, from the TalkMix folder, with TalkMix closed. Hidden browsers are used; no window shows. A test that finds its port in use stops and says so.

Touch nothing of yours (own ports, a throwaway data folder, no sound):

- `node test\qr-test.js`: the square code for the phone's camera. Starts nothing.
- `node test\sleep-test.js`: the server keeps running while its window is only disconnected.
- `node test\defmic-guard-test.js`: the default-microphone guard, with a stand-in for the helper whose "Windows" is a file.
- `node test\gate-test.js`: who may ask TalkMix for what (its own window, a program on this PC, a browser add-on, a web page), with the same stand-in.
- `node test\phone-test.js`: the phone remote (pairing, what a paired phone can see and do, and what it cannot), the phone's page with its two tabs at four screen sizes, the page as an app on the Home screen (its name and icon, the hint, a pretended notch and gesture bar), "Full screen" in a tab, and the commands for button tools, on 127.0.0.1 only. Needs Edge or Brave, used hidden as the phone. `TALKMIX_PHONE_SHOT=<file.png>` also saves pictures of the page and of the icon.
- `node test\starter-test.js`: the starter sounds and songs. Every one is made and checked by numbers (nothing is played). A first start adds them once, the button brings back only what is missing, and a browser add-on or a web page cannot ask for them. The last part presses the button on TalkMix's page in a hidden Edge or Brave; without one, that part is skipped.

`npm test` runs these six, one after the other.

- `node test\setup-test.js`: the installer, on its own because it builds and starts several small programs. It installs, updates and removes a made-up TalkMix in a throwaway folder, quietly, with the shortcuts and the list of installed apps switched off. It starts no TalkMix. `--zip <the zip made by pack.js>` does the same with the real download; a zip in `dist` is found by itself. The window, the real shortcuts and the entry in the list of installed apps are not part of it.

The tests below use the built helper: run `helper\build.cmd` first.

Touch the PC a little:

- `node test\e2e.js`: the whole app in a hidden browser with a fake microphone. It presses the F24 key system-wide and plays a very quiet 2-second tone on your speakers (set `TALKMIX_TEST_TONE_HZ=18500` for a tone nobody can hear). On a locked PC the key press cannot arrive, so that step is skipped and the test says so.
- `node test\tap-test.js`: the capture of one program's sound on its own. Plays a very quiet 2-second tone.
- `node test\addon-test.js`: the add-on in a separate hidden Firefox with a throwaway profile. It uses TalkMix's own port, so TalkMix must be closed; the test stops by itself if TalkMix is running.

Use your real devices. Never run these during a call:

- `node test\defmic-test.js`: changes the Windows default microphone for a few seconds and puts it back. Needs VB-CABLE.
- `node test\cable-test.js`: makes the cable the Windows default microphone for a few seconds and sends a tone into it. Needs VB-CABLE.
- `node test\live-check.js`: drives the TalkMix that is running, and plays your own first pad and a song.

`test\shot.js` is not a test: it takes a picture of the window with made-up sounds (or with the starter sounds, when `TALKMIX_SHOT_DECK=starter` is set).

## Removing TalkMix

1. Close TalkMix and wait ten seconds. It quits a few seconds after its window closes, and puts your old default microphone back.
2. If you used the installer: open Windows Settings > Apps > Installed apps, find TalkMix and choose **Uninstall**. (`uninstall.exe` in the TalkMix folder does the same.) It removes the files the setup installed, its shortcuts and its entry in that list, and nothing else. Your sounds and settings stay, unless you tick **Also delete my sounds and settings**. That cannot be undone.
   If you used the zip or built TalkMix yourself: delete its folder, and delete `%APPDATA%\TalkMix`. If Windows says that a file is in use, wait a little and try again.
3. If you allowed the phone remote: search Windows for "Allow an app through Windows Firewall" and remove the "Node.js JavaScript Runtime" lines, unless another program of yours needs them. (With the installer or the ready-made download, the line is for the Node.js that was in TalkMix's folder.)
4. If you loaded the add-on, remove it in Firefox under Add-ons and themes.
5. Uninstall VB-CABLE if you no longer want it. This was not tried, so the exact steps are not written here. Keep the unpacked VB-CABLE folder: the setup program in it is most likely also the one that removes the driver. Its maker, VB-Audio, can tell you how.
6. Put your voice app back as it was. In Discord, under Voice & Video, switch back on what you switched off for TalkMix, and set the input device back to "Default" or to your microphone if you chose "CABLE Output".

## Credits and licence

- The code was written with the help of an AI coding assistant.
- Credits and names that belong to others: [CREDITS.md](CREDITS.md). TalkMix is not connected with or approved by the maker of any product named here.
- Changes: [CHANGELOG.md](CHANGELOG.md).
- The installer and the ready-made download also hold Node.js. It is a separate program by its own authors, under its own licence (`node\LICENSE` in the download). It is not part of TalkMix and not under TalkMix's licence.
- Licence: GNU General Public License, version 3 (GPL-3.0-only). The full text is in [LICENSE](LICENSE). Copyright (C) 2026 the TalkMix authors. TalkMix is free software: you may use, share and change it under the terms of that licence. It comes with no warranty of any kind.
