# Security

TalkMix is an early preview, built and tried on one PC. This page says what it protects and what it does not, as the code is now.

## Reporting a problem

Report problems through the repository's issue page. If the details would put other users at risk, say only that you found a security problem and ask how to send the rest.

## What is protected

- **This PC only.** The main server listens on 127.0.0.1, port 38917, and answers only requests addressed to `127.0.0.1` or `localhost`.
- **Websites are refused.** A request that comes from another website is refused, whether a script, a form, a picture, sound or script tag, or a frame makes it. TalkMix's page tells the browser never to show it inside another page. (A link to TalkMix's page still opens it, in a tab of its own.) This relies on the marks current browsers put on requests (Origin, Sec-Fetch-Site).
- **Browser add-ons get a short list.** A request from a browser add-on may read the names and colours of the pads, which program's sound is switched on and whether sound is going out; switch "send Firefox sound" on and off and set its level; play a pad; stop all sounds; open the window. Everything else is refused. The window shows a note when an add-on switches Firefox sound on.
- **Three things are for TalkMix's own window only:** fetching the sound of a program, reporting which devices are in use (this decides the Windows default microphone), and "Fix it". The window proves itself with a key that is made new for every connection.
- **Program sound.** Only the program you chose is captured, and only while the switch is on. It is off again every time TalkMix starts.
- **Hotkeys.** Typing keys cannot be taken as a hotkey without Ctrl, Alt or Win. Mouse buttons, Esc and the Shift, Ctrl, Alt and Win keys cannot be taken at all.
- **Added sounds.** Only sound file types are accepted, up to 400 MB a file.
- **Phone remote.** Off until you switch it on. It listens on one home-network address (10.x, 172.16 to 172.31, 192.168.x), port 38918. After that it starts by itself only on a network that looks like the one it was switched on for: the same network adapter in Windows and the same address range. (See "What is not protected" for the limit of this.) A phone is paired with a 6-digit code that works once and for five minutes; wrong codes pause pairing. A paired phone can see the pad names, play and stop pads, stop everything and control the music, and nothing else. TalkMix keeps only a hash of each phone's key.

## What is not protected

- **No password.** Any program running on this PC, under any Windows account, can control TalkMix completely while it runs: play, add, rename and remove sounds, change settings and hotkeys, read where your sound files are, read the phone pairing code, and, by taking the window's place when no window is connected, capture the sound of a program.
- **Add-ons with wide access.** An add-on that has been given access to 127.0.0.1 or to all websites can open TalkMix's page in a tab and work through it. It can then do everything the window can. TalkMix cannot tell this from the real window. It does not even have to open a tab for reading: once TalkMix's page has been open in a browser, that browser sends the page's cookie along with such an add-on's requests too, and the add-on is then given what the page is given to read (your settings, device names, where your sound files are, the sound of your pads, the news). This was measured with Firefox.
- **The phone remote is not encrypted.** Anyone who can listen on the same Wi-Fi can copy a phone's key and press your pads until you remove that phone in TalkMix. A phone's key does not run out by itself.
- **The phone remote can start on another network.** TalkMix knows a network only by the name of the network adapter in Windows (usually "Wi-Fi") and the address range. Another Wi-Fi that uses the same address range is not told apart from the one at home, and many routers use the same range (192.168.1.x or 192.168.0.x). On such a network the phone remote starts by itself when TalkMix starts, with its pairing page open to that network. Switch the phone remote off before you take the PC anywhere else.
- **A VPN is known only by its name.** When TalkMix chooses a network by itself, it leaves out VPNs and virtual networks that it knows by the name of their adapter. One with a name it does not know (for example "Ethernet 2") can be chosen. The window shows the address in use; check it.
- **The programs are not signed.** `TalkMix.exe` and `bin\tmhelper.exe` are built on your own PC with `helper\build.cmd`, or they come already built in a ready-made download. Either way Windows cannot tell you who made them. Use a ready-made download only when you trust the person you got it from. The Node.js in a ready-made download is the program from nodejs.org, which is signed; `helper\pack.js` refuses to pack one whose signature is not valid, or is not the one of the OpenJS Foundation, which signs Node.js.
- **Files on disk are not encrypted.** Settings, added sounds and the window's browser profile are in `%APPDATA%\TalkMix`, readable by anything that runs under your Windows account.
- **Sound files are not checked.** A file you add is only looked at by its name; the browser in TalkMix's window decodes it.
- **The Windows default microphone.** If TalkMix is ended by force or the PC loses power, "CABLE Output" can stay the Windows default microphone until TalkMix is started again or you choose another one in Windows.
