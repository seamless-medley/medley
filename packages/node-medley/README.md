# node-medley

[![NPM Version](https://img.shields.io/npm/v/%40seamless-medley%2Fmedley?color=5bc664)](https://www.npmjs.com/package/@seamless-medley/medley)
[![node-medley native module](https://github.com/seamless-medley/medley/actions/workflows/node-medley.yml/badge.svg?branch=main)](https://github.com/seamless-medley/medley/actions/workflows/node-medley.yml)


`node-medley` is a Node.js native module built on top of [JUCE](https://github.com/juce-framework/JUCE) framework. It provides audio playback to both audio output device and [Node.js stream](https://nodejs.org/api/stream.html)

# Features
- Cross-platform
- Seamless playback with automatic track transitions
- Smooth track transition, with customizable transition points
- Track metadata reading, including cover art and lyrics
- ReplayGain support
- Audio level normalization (in conjunction with ReplayGain)
- Built-in audio limiter
- Built-in Karaoke effect (vocal removal)
- Track variations, other versions of a track (such as one without vocals)
  which play in sync with the original
- Audio level measurement
- Play directly to audio device
- Consumption of PCM data via Node.js streams

# Supported platforms
- `linux/amd64`
- `linux/arm64`
- `win32/x64`
- `macOS/x64`
- `macOS/arm64`

# Table of contents
- [Installation](#installation)
- [Getting started](#getting-started)
- [Supported File Formats](#supported-file-formats)
- [Guide](#guide)
- [API](#api)

# Installation

### Linux Requirements

To install on Linux system, you'll need to install the following dependencies:

- `asound`
    - Required for audio output on Linux systems
- `freetype`
    - Required by JUCE framework (but not actively used)
- `opus` and `opusfile`
    - For decoding .opus audio files

### Debian/Ubuntu
```sh
sudo apt-get install libasound2 libfreetype6 libopus0 libopusfile0
```

### RHEL/Fedora/Rocky Linux
```sh
sudo dnf install alsa-lib freetype opus opusfile
```

### Install the npm package

### With `npm`:
```sh
npm i @seamless-medley/medley
```

### With `pnpm`:
```sh
pnpm add @seamless-medley/medley
```

# Getting started

```ts
import { createMedley } from '@seamless-medley/medley';

// Create both `medley` and `queue` instances
const { medley, queue } = createMedley();

// Add tracks to the `queue` and start playing
queue.add('/path/to/file');
queue.add('/path/to/file2');
medley.play();
```
> This will start playback on the default audio device.

Alternatively, you can create instances manually:

```ts
import { Medley, Queue } from '@seamless-medley/medley';

const queue = new Queue();
const medley = new Medley(queue);

// Add tracks to the `queue` and start playing
queue.add('/path/to/file');
queue.add('/path/to/file2');
medley.play();
```

# Supported File Formats
Currently, the supported file formats include: `wav`, `aiff`, `mp3`, `ogg`, `flac` and `opus`. More formats may be added in the future.

# Guide

- [Getting available audio devices](#getting-available-audio-devices)
- [Selecting audio device](#selecting-audio-device)
- [Null Audio device](#null-audio-device)
- [Getting PCM data](#getting-pcm-data)
- [Dynamic queue](#dynamic-queue)
- [Check if a track is loadable](#check-if-a-track-is-loadable)
- [Getting metadata](#getting-metadata)
- [Getting cover art and lyrics](#getting-cover-art-and-lyrics)
- [Reading audio level information](#reading-audio-level-information)
- [Normalizing tracks audio level](#normalizing-tracks-audio-level)
- [Custom transition point](#custom-transition-point)
- [Track variations](#track-variations)

## Getting available audio devices

Simply use the [getAvailableDevices](#getavailabledevices) method.

## Selecting audio device

Utilize data returned from the [getAvailableDevices](#getavailabledevices) method with the [setAudioDevice](#setaudiodevicedescriptor) method.

*Example:*
```js
// Use the default device of the first type

const allDevices = medley.getAvailableDevices();
medley.setAudioDevice({
    type: allDevices[0].type,
    device: allDevices[0].defaultDevice
});

```

## Null Audio device

`node-medley` includes a special audio device called `Null Device` which does not output sound to a physical audio device.

This is useful in environments without installed audio devices or when only PCM audio data consumption is needed, see [requestAudioStream](#requestaudiostreamoptions) method.

*Example:*
```js
medley.setAudioDevice({ type: 'Null', device: 'Null Device' });
```

## Getting PCM data

```js
// Request a stream of signed 16-bit, little endian audio at 48000 sample rate
const result = await medley.requestAudioStream({
    format: 'Int16LE',
    sampleRate: 48000
});

// Pipe to another stream
result.stream.pipe(/* destination */);

// Or intercept data with the `data` event
result.stream.on('data', (buffer) => {
    // Do something with `buffer`
});

// When finished, don't forget the delete the stream
medley.deleteAudioStream(result.id);
```

## Dynamic queue

Sometimes, preloading all tracks can lead to monotony, so the queue can dynamically update using the  [enqueueNext event](#enqueuenextdone)

*Example:*
```js
medley.on('enqueueNext', (done) => {
    const newTrack = getNewFreshTrack(); // Logic for fetching new track
    queue.add(newTrack);
    done(true);
});
```

## Check if a track is loadable

Use [isTrackLoadable](#istrackloadabletrack) static method.

## Getting metadata

Metadata can be retrieved in two ways:

1. From a file path
    - Use [getMetadata](#getmetadatapath) static method
2. From the deck
    - Use [getDeckMetadata](#getdeckmetadatadeckindex) method

## Getting cover art and lyrics

Utilize the [getCoverAndLyrics](#getcoverandlyricspath) method.

## Reading audio level information

Real-time audio level are accessible via the [level](#level) property.

*Example:*
```js
// Read audio levels at a rate of 30 times per second
setInterval(() => {
    const audioLevel = medley.level;
    // Use the value returned
}, 1000 / 30);

```

## Normalizing tracks audio level

[ReplayGain](https://en.wikipedia.org/wiki/ReplayGain) analyzes and adjusts perceived loudness.

`node-medley` supports reading ReplayGain `Track-gain` metadata embeded in audio files.

To embed it, use one of these [scanners](https://en.wikipedia.org/wiki/ReplayGain#Scanners).

Usually, ReplayGain attenuates the played back audio, a `make-up` gain should be applied to boost the audio level back to the normalized level, you can change this `make-up` gain by changing the [replayGainBoost](#replaygainboost) property.

The `make-up` gain will not cause clipping, because there is an audio limiter preventing that from happening in the audio pipline.

## Custom transition point

`node-medley` automatically analyzes track to find audio positions in which it should start/stop playing and also the positions/durations the transition between track should occur.

but, sometimes this may not be as intended, you can customize that by giving `node-medley` some hints.

The hints can come from the metadata embed in the track itself using user-defined tag, here are the supported tags:

- `CUE-IN` or `CUE_IN` - Start position of the track, in seconds
    > This correspond to the [TrackInfo](#trackinfo) `cueInPosition` property.

- `CUE-OUT` or `CUE_OUT` - Stop position of the track, in seconds
    > This correspond to the [TrackInfo](#trackinfo) `cueOutPosition` property.

Alternatively, you can provide that values when adding a track into the queue.

See also:
- [TrackInfo](#trackinfo)
- [Queue::add](#addtrack)

## Track variations

A variation is another audio file of the same track, such as a version without vocals.
`node-medley` plays it in sync with the original, and you choose how much of each you hear.

Give a track its variations when you add it to the queue:

```ts
queue.add({
  path: '/music/song.mp3',
  variations: {
    noVocals: {
      path: '/music/song-no_vocals.mp3',
      offsetSeconds: -0.025, // optional
      gainDb: 2.2            // optional
    }
  }
});
```

Then pick a variation by name, and set how much of it you hear:

```ts
medley.currentVariation = 'noVocals';
medley.variationMix = 1; // 0 is the original only, 1 is the variation only
```

Every deck follows these two properties, so your choice stays in place for the next track.
A track without that variation plays the original.

- A change of `variationMix`, or clearing `currentVariation`,
  fades over about 80 milliseconds, so it makes no click.
- The original plays whenever the variation is not ready, or when it has ended.
- The engine opens the variation file when the track loads into a deck.
  If it cannot open the file, it writes a warning to the log and the track plays the original.
- The variation can have a different sample rate or file format from the original,
  but it must have the same content and run at the same speed.

If a track is in the queue already, or loaded in a deck,
use [addTrackVariation](#addtrackvariationoriginalpath-name-variation).

Use `offsetSeconds` and `gainDb` to line up the variation with the original.
A tool that makes a variation, such as [Stemia](../stemia),
may delay the audio a little and change its loudness.
It measures both values, so you can pass them on.

To hear it, run `pnpm variation-demo`.
The up and down arrow keys change `variationMix`, and the left and right arrow keys seek.
The `N` key skips to the next track.

# API

- [Functions](#functions)
    - [createMedley](#createmedleyoptions)

- [Medley](#medley-class)
    - Methods
        - [play](#playshouldfade--true)
        - [stop](#stopshouldfade--true)
        - [togglePause](#togglepauseshouldfade--true)
        - [fadeOut](#fadeout)
        - [seek](#seektime-deckindex)
        - [seekFractional](#seekfractionalfraction-deckindex)
        - [getDeckPositions](#getdeckpositionsdeckindex)
        - [getDeckMetadata](#getdeckmetadatadeckindex)
        - [getAvailableDevices](#getavailabledevices)
        - [getAudioDevice](#getaudiodevice)
        - [setAudioDevice](#setaudiodevicedescriptor)
        - [requestAudioStream](#requestaudiostreamoptions)
        - [updateAudioStream](#updateaudiostreamid-options)
        - [deleteAudioStream](#deleteaudiostreamid)
        - [getFx('karaoke')](#getfxtype-karaoke)
        - [setFx('karaoke')](#setfxtype-karaoke-params)
        - [addTrackVariation](#addtrackvariationoriginalpath-name-variation)
    - Properties
        - [playing](#playing)
        - [paused](#paused)
        - [volume](#volume)
        - [fadingCurve](#fadingcurve)
        - [maximumFadeOutDuration](#maximumfadeoutduration)
        - [minimumLeadingToFade](#minimumleadingtofade)
        - [replayGainBoost](#replaygainboost)
        - [currentVariation](#currentvariation)
        - [variationMix](#variationmix)
        - [level](#level)
    - Events
        - [Deck Events](#deck-events)
            - [loaded](#loaded)
            - [unloaded](#unloaded)
            - [started](#started)
            - [finished](#finished)
        - [enqueueNext](#enqueuenextdone)
        - [audioDeviceChanged]()
    - Static methods
        - [getInfo](#getinfo)
        - [isTrackLoadable](#istrackloadabletrack)
        - [getMetadata](#getmetadatapath)
        - [getAudioProperties](#getaudiopropertiespath)
        - [getCoverAndLyrics](#getcoverandlyricspath)

- [Queue](#queue-class)
    - Methods
        - [add](#addtrack)
        - [insert](#insertindex-track)
        - [delete](#deleteindex-count--1)
        - [swap](#swapindex1-index2)
        - [move](#movecurrentindex-newindex)
        - [get](#getindex)
        - [set](#setindex-track)
        - [toArray](#toarray)
    - Properties
        - [length](#length-property)

- [TrackInfo](#trackinfo)
- [TrackVariation](#trackvariation)
- [Metadata](#metadata)

## Functions

### `createMedley(options?)`

A convenience function that creates and returns both a `Medley` and `Queue` instance together.

**Parameters:**
- `options?` - Optional configuration object, same as [Medley constructor options](#options)

**Returns:**

An object containing:
- `medley` - A new [Medley](#medley-class) instance initialized with the queue
- `queue` - A new [Queue](#queue-class) instance

**Example:**

```ts
import { createMedley } from '@seamless-medley/medley';

const { medley, queue } = createMedley();

queue.add('/path/to/track.mp3');
medley.play();
```

This is equivalent to:

```ts
import { Medley, Queue } from '@seamless-medley/medley';

const queue = new Queue();
const medley = new Medley(queue);

queue.add('/path/to/track.mp3');
medley.play();
```

## `Medley` class

This is the main class, the constructor accepts an instance of the [Queue](#queue-class) class.

```ts
new Medley(queue, options)
```

> **NOTE**: JavaScript `Array` cannot be used as a queue.

#### Options?
- `logging` *(boolean?)* - Enable logging, See [*log* event](#log)
- `skipDeviceScanning` *(boolean?)* - Skip scanning for audio devices

**Methods**
### `play(shouldFade = true)`

Start playing, if the playing was previously paused it will be resumed.

The `shouldFade` parameter is used only when resuming.

### `stop(shouldFade = true)`

Stop playing.

### `togglePause(shouldFade = true)`

Toggle play/pause.

### `fadeOut()`

Forcefully transit to the next track with a fade-out effect.

## `seek(time, deckIndex?)`

- `time` *(number)* - Time in seconds.
- `deckIndex` *(number?)* - Deck index, possible values are: `0`, `1`, `2`

## `seekFractional(fraction, deckIndex?)`
- `fraction` *(number)* - Fraction of the track's length.
    - `0` - Seek to the beginning.
    - `0.5` Seek to the middle of the track.

- `deckIndex` optional deck index, possible values are: `0`, `1`, `2`

## `getDeckPositions(deckIndex?)`

- `deckIndex` *(number?)* - Deck index, possible values are: `0`, `1`, `2`.
  Without it, the method uses the main deck.

Throws a `RangeError` if `deckIndex` is not a valid deck. Otherwise, returns an `object` with:

- `current` *(number?)* - Current playing position
- `duration` *(number?)* - Total duration
- `first` *(number?)* - First audible position
- `last` *(number?)* - Last audible position
- `leading` *(number?)* - Fade-in position
- `trailing` *(number?)* - Fade-out position
- `cuePoint` *(number?)*
- `transitionStart` *(number?)*
- `transitionEnd` *(number?)*

## `getDeckMetadata(deckIndex?)`

- `deckIndex` *(number?)* - Deck index, possible values are: `0`, `1`, `2`.
  Without it, the method uses the main deck.

Returns [Metadata](#metadata) for the specified `deckIndex`,
or `undefined` if the deck has no track loaded.

## `getAvailableDevices()`

Returns `array` of `object` describing audio devices.

- `type` *(string)* - Device type
- `isCurrent` *(boolean)* - `true` if this device type is currently selected
- `devices` *(string[])* - List of devices of this type
- `defaultDevice` *(string)* - Default device name of this type
- `currentDevice` *(string | undefined)* - Currently selected device name of this type, `undefined` if none

## `getAudioDevice()`

Get the audio device currently being selected, returns `undefined` if none.

If available, returns an `object` with:

- `type` *(string)* - Device type
- `device` *(string)* - Device name

## `setAudioDevice(descriptor)`

Set audio device used for playback.

The `descriptor` is an `object` containing:

- `type` *(string?)* - Device type, if omitted, the currently selected device type is used
- `device` *(string?)* - Device name, if omitted, the default

> If both fields are omitted, this method does nothing.

Returns `false` if the specified device cannot be used.

Returns `true` if some device is selected.

> Use [getAudioDevice()](#getaudiodevice) to get the actual selected device.

## `requestAudioStream(options?)`

Request a PCM audio data stream

`options?` is an `object` with:

- `sampleRate` *(number)* - Sample rate for the PCM data. Defaults to the default device's sample rate if omitted.

- `format` - Audio sample format, possible values are:
    - `Int16LE` - 16 bit signed integer, little endian
    - `Int16BE` - 16 bit signed integer, big endian
    - `FloatLE` - 32 bit floating point, little endian
    - `FloatBE` - 32 bit floating point, big endian

- `bufferSize` *(number)* - Maximun frames the internal buffer can hold, increase this value helps reduce stuttering in some situations
    - Default value is 250ms (`deviceSampleRate` * 0.25)

- `buffering` *(number)*:
    - Number of frames to buffer before returning the buffered frames back to Node.js stream
    - Reducing this value will cause the stream to pump faster
    - Default value is 10ms  (`deviceSampleRate` * 0.01)

- `gain` *(number)* - Output gain, a floating point number ranging from 0 to 1

- `fx` *(object)* - Effects parameter:

    - `karaoke`: Parameters for the karaoke effect, see [setFx(type: 'karaoke', params)](#setfxtype-karaoke-params)

Returns a `Promise` of `object` with:

- `id` *(number)* - The request id, use this value to update or delete the requested stream

- `channels` *(number)* - Number of audio channels, This is usuaully `2`

- `originalSampleRate` *(number)* - Original sample rate in audio pipeline

- `sampleRate` *(number)* - Sample rate as requested

- `bitPerSample` *(number)* - Bit per sample, depending on the `format`
    - `16` - for `Int16LE` of `Int16BE`
    - `32` - for `FloatLE` of `FloatBE`

- `stream` *(Readable)* - Readable stream, for consuming PCM data

- `update` *((options) => boolean)* - Update this audio stream, the `options` is the same as [updateAudioStream(id, options)](#updateaudiostreamid-options)

- `getLatency` *() => number* - Get the audio latency

- `getFx` - See [getFx](#getfxtype-karaoke)
    > Calling this method from this object only effects the corresponding stream, but does not effect the main output.

- `setFx` - See [setFx](#setfxtype-karaoke-params)
    > Calling this method from this object only effects the corresponding stream, but does not effect the main output.

## `updateAudioStream(id, options)`

Update the requested audio stream specified by `id` returned from [requestAudioStream](#requestaudiostreamoptions) method.

`options` is an `object` with:

- `gain` *(number)* - Output gain, a floating point number ranging from 0 to 1

- `buffering` - See [requestAudioStream](#requestaudiostreamoptions)

- `fx` *(object)* - Effects parameter:

    - `karaoke`: Parameters for the karaoke effect, see [setFx(type: 'karaoke', params)](#setfxtype-karaoke-params)

Returns `true` if succeeded.

## `deleteAudioStream(id)`

Delete the requested audio stream specified by `id` returned from [requestAudioStream](#requestaudiostreamoptions) method.

## `getFx(type: 'karaoke')`

Get all parameter values for the karaoke effect.

Returns an `object` with:

- `enabled` *(boolean)*

- `mix` *(number)* - Dry/Wet for the karaoke effect

- `lowpassCutoff` *(number)* - Cut off frequency for the low pass filter

- `lowpassQ` *(number)* - Quality factor for the low pass filter

- `highpassCutoff` *(number)* - Cut off frequency for the high pass filter

- `highpassQ` *(number)* - Quality factor for the high pass filter

## `setFx(type: 'karaoke', params)`

Set karaoke effect parameters.

The `params` is an `object` with:

- `enabled` *(boolean?)*

- `dontTransit` *(boolean?)* - Do not apply dry/wet mix transition while enabling/disabling the effect. Must be used with the `enabled` property.

- `mix` *(number?)* - Dry/Wet for the karaoke effect

- `lowpassCutoff` *(number?)* - Cut off frequency for the low pass filter

- `lowpassQ` *(number?)* - Quality factor for the low pass filter

- `highpassCutoff` *(number?)* - Cut off frequency for the high pass filter

- `highpassQ` *(number?)* - Quality factor for the high pass filter

Returns `true` if succeeded.

## `addTrackVariation(originalPath, name, variation)`

Adds a variation to a track which is in the queue already, or loaded in a deck.
See [Track variations](#track-variations).

- `originalPath` *(string)* - File path of the track,
  the same as its `path` in [TrackInfo](#trackinfo)

- `name` *(string)* - Name of the variation

- `variation` *([TrackVariation](#trackvariation))*

The method adds the variation to every track in the queue with this path,
and to every deck which has this track loaded.
A deck starts using it at once.

Returns `true` if it found at least one such track, and `false` if it found none.

Throws a `TypeError` if a parameter is missing, or if `variation` is not an `object`.

**Properties**

## `playing`

Type: `boolean`

**Read only**

Returns `true` if playing, but not affected by the `paused` property.

## `paused`

Type: `boolean`

**Read only**

Returns `true` if playing but has been paused.

## `volume`

Type: `number`

Audio volume in linear scale.

`0` = Silent

`1` = 0dBFS

## `fadingCurve`

Type: `number`

Minimum: `0`

Maximum: `100`

S-Curve value used for fading in/out.

## `maximumFadeOutDuration`

Type: `number`

Maximum duration in seconds for the fade-out transition between tracks.

## `minimumLeadingToFade`

Type: `number`

Duration in seconds at the beginning of a track to be considered as having a long intro.

A track with a long intro will cause a fading-in to occur during transition.

## `replayGainBoost`

Type: `number`

Default: `9.0`

Gain (in dB) to boost for tracks with ReplayGain metadata embeded, default to 9.0dB.

If a track has no ReplayGain metadata, this value is ignored.

## `currentVariation`

Type: `string | undefined`

Name of the [variation](#track-variations) which every deck blends into its output.
A deck without a variation of this name plays the original.

Set it to `undefined` to stop using a variation, which then fades out.

## `variationMix`

Type: `number`

Minimum: `0`

Maximum: `1`

Default: `0`

How much of the [variation](#track-variations) you hear.

`0` = The original only

`1` = The variation only

The engine limits a value outside this range to the nearest end.

## `level`

**Read only**

Returns an `object` with:

- `left` - Left channel level
- `right` - Right channel level

With each channel having:

- `magnitude` *(number)* - Audio level

- `peak` *(number)* - Holding peak

## reduction

**Read only**

Returns audio reduction level in dB

Audio reduction occur during the internal audio processing

**Events**

## Deck events

*Parameters:*

- `deckIndex` *(number)* - Deck index where the event occur

- `trackPlay` - An object describing detail of the play session for the Deck.
    - `uuid` *(string)* - A unique string identifying the `trackPlay` itself
    - `track` - Track, see [TrackInfo](#trackinfo)
    - `duration` *(number)* - Track duration

## `loaded`

Emits when a track has been loaded into a Deck.

## `unloaded`

Emits when a track has been unloaded from a Deck.

## `started`

Emits when a Deck starts playing.

## `finished`

Emits when a Deck finishes playing.

## `mainDeckChanged`

Emits when a Deck becomes the main playing Deck.

## `enqueueNext(done)`

Emits when the playing queue is exhausted and needs to be filled.

See [Dynamic quque](#dynamic-queue)

*Parameter:*
- `done` - Call this function in the event handler with `true` value to inform `node-medley` that at least a track has been added to the queue and should be loaded.

## `audioDeviceChanged`

Emits when the audio device changes, use [getAudioDevice](#getaudiodevice) method to get the current audio device.

## `log`
Emits when a log message is pushed from the native module.

> Logging must be enabled when constructing the Medley instance, see [Medley class options](#options)

*Parameter:*
- `level` *(number)* - Log level

    | name |value|
    |------|-----|
    |trace | -1  |
    |debug |  0  |
    |info  |  1  |
    |warn  |  2  |
    |error |  3  |
    |fatal |  4  |

- `name` *(string)* - The logger's name
- `msg` *(string)* - Log message

**Static methods**

## `getInfo`

Returns an `object` containing information about `node-medley`

- `runtime`:
    - `file` - Node native module file name
    - `runtime` - Runtime name
    - `napi` - `node-addon-api` version

- `version` - `node-medley` version number

- `juce` - Detail for the [JUCE](https://github.com/juce-framework/JUCE) framework library being linked into `node-medley`
    - `version`
    - `cpu`
        - `intel` - Intel CPU
        - `arm` - ARM CPU
        - `arm64` - ARM64 CPU
        - `aarch64` - ARM64 CPU
        - `sse` - SIMD supports on x84_64 CPU
        - `neon` - SIMD supports on ARM CPU
        - `vdsp` - [vDSP](https://developer.apple.com/documentation/accelerate/vdsp) supports on macOS

## `isTrackLoadable(track)`

Returns `true` if the `track` can be loaded and played.

## `getMetadata(path)`

Returns [Metadata](#metadata) for `path`

## `getAudioProperties(path)`

Returns [AudioProperties](#audioproperties) for `path`

> Please note that this function may scan the whole file in order to get a good result.

## `getCoverAndLyrics(path)`

Returns an `object` with:

- `cover` *(Buffer)* - Cover art data

- `coverMimeType` *(string)* - Cover art MIME type

- `lyrics` *(string)* - Raw lyrics data

## `Queue` class

The queue class provides a list of tracks to the [Medley](#medley-class) class.

**Constructor**

### `new Queue(tracks?)`

Create a new instance of the `Queue` class, an optional `tracks` is an array of tracks to initially fill the queue.

The `Queue` class is straightforward, For more control over your tracks list, manage it manually and provide a track when the `Medley` object requires one, see [enqueueNext event](#enqueuenextdone)

**Methods**

### `add(track)`
Add a track to the queue, see [TrackInfo](#trackinfo)
### `add(tracks)`
Add a list of tracks to the queue, see [TrackInfo](#trackinfo)

### `insert(index, track)`
### `insert(index, tracks)`

Insert track(s) at position specified by the `index` parameter.

### `delete(index, count = 1)`

Delete tracks(s) specified by `count` starting from `index`.

### `swap(index1, index2)`

Swap tracks.

### `move(currentIndex, newIndex)`

Move a track from `currentIndex` to `newIndex`.

### `get(index)`

Get the track at `index`

### `set(index, track)`

Set the track at `index`

### `toArray()`

Returns a new shallow copy of all tracks.

**Properties**

### `length` property

Total number of tracks in the queue.

# TrackInfo

A `TrackInfo` can be either a `string` to file path, or an `object` with:

- `path` *(string)* - File path

- `cueInPosition` *(number?)* - Start position of the track

- `cueOutPosition` *(number?)* - Stop position of the track

- `disableNextLeadIn` *(boolean?)*
    - Disables the lead-in of the next track, useful for transitioning from jingles/sweepers.
    - The lead-in is the position where it is considered as the start singing point, usually presented in a track which has smooth/long beginning.

- `variations` *(object?)* - Other versions of the track.
  The keys are the variation names, and each value is a [TrackVariation](#trackvariation).
  See [Track variations](#track-variations).

# TrackVariation

An `object` with:

- `path` *(string)* - File path of the variation

- `offsetSeconds` *(number?)* - Default: `0`.
  The engine plays the variation at the position of the original minus this value.
  A negative value reads the variation ahead, which fixes a variation that starts late.

- `gainDb` *(number?)* - Default: `0`.
  Gain of the variation, in **dB**, to match its loudness to the original.

# Metadata
  - `title` *(string?)*
  - `artist` *(string?)*
  - `album` *(string?)*
  - `isrc` *(string?)* - [International Standard Recording Code](https://en.wikipedia.org/wiki/International_Standard_Recording_Code)
  - `albumArtist` *(string?)*
  - `originalArtist` *(string?)*
  - `trackGain` *(number?)* - [ReplayGain](https://en.wikipedia.org/wiki/ReplayGain) value in **dB (decibels)**, `0` means no `ReplayGain` value for this track
  - `bpm` *(number?)* - Beats Per Minute
  - `comments` *([string, string][])* - List of key/value pairs for all user-defined comments

# AudioProperties
  - `bitrate` *(number?)* - in **Kbps**
  - `sampleRate` *(number?)* - in **Hz**
  - `duration` *(number?)* - in **seconds**

# Demo musics
Demo music from [Bensound.com](https://bensound.com)

The variation demo (`demo/variation-demo`) uses music from [Free Stock Music](https://www.free-stock-music.com).
See [`CREDITS.md`](demo/variation-demo/CREDITS.md) for the credits and the licences.

