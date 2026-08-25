using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

[assembly: AssemblyTitle("VideoSaver")]
[assembly: AssemblyDescription("将已获授权的 HLS 视频保存为 MP4 文件")]
[assembly: AssemblyProduct("VideoSaver")]
[assembly: AssemblyCompany("VideoSaver Contributors")]
[assembly: AssemblyCopyright("Copyright © 2026 VideoSaver Contributors")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]
[assembly: AssemblyInformationalVersion("1.0.0")]

namespace VideoSaver
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application application = new Application();
            application.ShutdownMode = ShutdownMode.OnMainWindowClose;
            application.Run(new MainWindow());
        }
    }

    internal sealed class MainWindow : Window
    {
        private const string EmbeddedLogoResourceName = "VideoSaver.Assets.VideoSaver.png";
        private static readonly ImageSource ApplicationLogo = LoadEmbeddedLogo();
        private static readonly Brush PageBackground = MakeBrush("#F4F6F9");
        private static readonly Brush CardBackground = MakeBrush("#FFFFFF");
        private static readonly Brush PrimaryText = MakeBrush("#172033");
        private static readonly Brush SecondaryText = MakeBrush("#687386");
        private static readonly Brush InputBorderBrush = MakeBrush("#DCE2EA");
        private static readonly Brush AccentBrush = MakeBrush("#2563EB");
        private static readonly Brush AccentSoftBrush = MakeBrush("#EFF6FF");
        private static readonly Brush SuccessBrush = MakeBrush("#15803D");
        private static readonly Brush WarningBrush = MakeBrush("#B45309");
        private static readonly Brush ErrorBrush = MakeBrush("#B91C1C");

        private TextBox urlTextBox;
        private TextBlock urlPlaceholder;
        private TextBox outputTextBox;
        private Button pasteButton;
        private Button chooseButton;
        private Button downloadButton;
        private TextBlock mediaTitleText;
        private TextBlock mediaDetailsText;
        private TextBlock statusIconText;
        private Border statusIconBorder;
        private TextBlock progressStateText;
        private TextBlock progressBytesText;
        private Border progressTrack;
        private Border progressFill;

        private Process activeProcess;
        private int currentRun;
        private bool isDownloading;
        private bool cancelRequested;
        private bool shutdownStarted;
        private bool closingAllowed;
        private string completedPath;
        private string pendingCompletedPath;
        private string pendingErrorMessage;
        private string pendingWarningMessage;
        private string lastErrorLine;
        private double progressPercent;

        internal MainWindow()
        {
            Title = "视频保存器";
            Icon = ApplicationLogo;
            Width = 720;
            Height = 560;
            ResizeMode = ResizeMode.CanMinimize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = PageBackground;
            FontFamily = new FontFamily("Segoe UI");
            Foreground = PrimaryText;
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;

            Content = BuildInterface();
            Closing += OnWindowClosing;
            Closed += OnWindowClosed;
        }

        private UIElement BuildInterface()
        {
            Grid root = new Grid();
            root.Margin = new Thickness(34, 22, 34, 16);
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            Grid header = new Grid();
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            Image logo = new Image();
            logo.Source = ApplicationLogo;
            logo.Width = 46;
            logo.Height = 46;
            logo.Margin = new Thickness(0, 1, 13, 0);
            logo.HorizontalAlignment = HorizontalAlignment.Left;
            logo.VerticalAlignment = VerticalAlignment.Center;
            logo.Stretch = Stretch.Uniform;
            logo.SnapsToDevicePixels = true;
            Grid.SetColumn(logo, 0);
            header.Children.Add(logo);

            StackPanel headerText = new StackPanel();
            headerText.VerticalAlignment = VerticalAlignment.Center;
            TextBlock heading = new TextBlock();
            heading.Text = "视频保存器";
            heading.FontSize = 27;
            heading.FontWeight = FontWeights.SemiBold;
            heading.Foreground = PrimaryText;
            headerText.Children.Add(heading);

            TextBlock subtitle = new TextBlock();
            subtitle.Text = "粘贴播放网址，保存为可在手机上播放的 MP4 文件";
            subtitle.Margin = new Thickness(0, 2, 0, 0);
            subtitle.FontSize = 13;
            subtitle.Foreground = SecondaryText;
            headerText.Children.Add(subtitle);
            Grid.SetColumn(headerText, 1);
            header.Children.Add(headerText);
            Grid.SetRow(header, 0);
            root.Children.Add(header);

            Border card = new Border();
            card.Margin = new Thickness(0, 13, 0, 0);
            card.Padding = new Thickness(21, 18, 21, 18);
            card.Background = CardBackground;
            card.CornerRadius = new CornerRadius(16);
            card.Effect = new DropShadowEffect
            {
                BlurRadius = 22,
                ShadowDepth = 4,
                Opacity = 0.10,
                Color = Color.FromRgb(32, 44, 66)
            };

            StackPanel form = new StackPanel();
            form.Children.Add(CreateFieldLabel("视频网址"));

            Grid urlRow = new Grid();
            urlRow.Margin = new Thickness(0, 6, 0, 0);
            urlRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            urlRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(76) });

            Border urlBorder = CreateInputBorder();
            urlBorder.Margin = new Thickness(0, 0, 10, 0);
            Grid urlInputGrid = new Grid();
            urlTextBox = CreateTextBox(false);
            urlTextBox.ToolTip = "输入 FreeOK 播放页或直接的 HTTPS m3u8 地址";
            urlTextBox.TextChanged += OnUrlTextChanged;
            urlInputGrid.Children.Add(urlTextBox);

            urlPlaceholder = new TextBlock();
            urlPlaceholder.Text = "https://www.freeokk.pro/play/...";
            urlPlaceholder.Foreground = MakeBrush("#9AA4B2");
            urlPlaceholder.FontSize = 13;
            urlPlaceholder.VerticalAlignment = VerticalAlignment.Center;
            urlPlaceholder.Margin = new Thickness(1, 0, 0, 0);
            urlPlaceholder.IsHitTestVisible = false;
            urlInputGrid.Children.Add(urlPlaceholder);
            urlBorder.Child = urlInputGrid;
            Grid.SetColumn(urlBorder, 0);
            urlRow.Children.Add(urlBorder);

            pasteButton = CreateButton("粘贴", AccentSoftBrush, AccentBrush, 10);
            pasteButton.Click += OnPasteClicked;
            pasteButton.ToolTip = "从剪贴板粘贴网址";
            Grid.SetColumn(pasteButton, 1);
            urlRow.Children.Add(pasteButton);
            form.Children.Add(urlRow);

            TextBlock supportHint = new TextBlock();
            supportHint.Text = "首版支持任意 FreeOK 播放页，也支持直接的 HTTPS m3u8 地址";
            supportHint.Margin = new Thickness(1, 5, 0, 0);
            supportHint.FontSize = 11.5;
            supportHint.Foreground = SecondaryText;
            form.Children.Add(supportHint);

            TextBlock outputLabel = CreateFieldLabel("保存位置");
            outputLabel.Margin = new Thickness(0, 11, 0, 0);
            form.Children.Add(outputLabel);

            Grid outputRow = new Grid();
            outputRow.Margin = new Thickness(0, 6, 0, 0);
            outputRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            outputRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(86) });

            Border outputBorder = CreateInputBorder();
            outputBorder.Margin = new Thickness(0, 0, 10, 0);
            outputTextBox = CreateTextBox(true);
            outputTextBox.Text = GetInitialOutputDirectory();
            outputTextBox.ToolTip = outputTextBox.Text;
            outputBorder.Child = outputTextBox;
            Grid.SetColumn(outputBorder, 0);
            outputRow.Children.Add(outputBorder);

            chooseButton = CreateButton("选择目录", AccentSoftBrush, AccentBrush, 10);
            chooseButton.Click += OnChooseDirectoryClicked;
            Grid.SetColumn(chooseButton, 1);
            outputRow.Children.Add(chooseButton);
            form.Children.Add(outputRow);

            Border infoPanel = new Border();
            infoPanel.Height = 60;
            infoPanel.Margin = new Thickness(0, 13, 0, 0);
            infoPanel.Padding = new Thickness(13, 0, 13, 0);
            infoPanel.Background = MakeBrush("#F8FAFC");
            infoPanel.BorderBrush = MakeBrush("#E7EBF1");
            infoPanel.BorderThickness = new Thickness(1);
            infoPanel.CornerRadius = new CornerRadius(12);

            Grid infoGrid = new Grid();
            infoGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(42) });
            infoGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            statusIconBorder = new Border();
            statusIconBorder.Width = 32;
            statusIconBorder.Height = 32;
            statusIconBorder.CornerRadius = new CornerRadius(16);
            statusIconBorder.Background = AccentSoftBrush;
            statusIconBorder.VerticalAlignment = VerticalAlignment.Center;
            statusIconBorder.HorizontalAlignment = HorizontalAlignment.Left;
            statusIconText = new TextBlock();
            statusIconText.Text = "↓";
            statusIconText.FontSize = 16;
            statusIconText.FontWeight = FontWeights.SemiBold;
            statusIconText.Foreground = AccentBrush;
            statusIconText.HorizontalAlignment = HorizontalAlignment.Center;
            statusIconText.VerticalAlignment = VerticalAlignment.Center;
            statusIconBorder.Child = statusIconText;
            Grid.SetColumn(statusIconBorder, 0);
            infoGrid.Children.Add(statusIconBorder);

            StackPanel mediaTextPanel = new StackPanel();
            mediaTextPanel.VerticalAlignment = VerticalAlignment.Center;
            mediaTitleText = new TextBlock();
            mediaTitleText.Text = "等待开始";
            mediaTitleText.FontSize = 13;
            mediaTitleText.FontWeight = FontWeights.SemiBold;
            mediaTitleText.Foreground = PrimaryText;
            mediaTitleText.TextTrimming = TextTrimming.CharacterEllipsis;
            mediaTextPanel.Children.Add(mediaTitleText);

            mediaDetailsText = new TextBlock();
            mediaDetailsText.Text = "粘贴 FreeOK 播放页或 HTTPS m3u8 地址";
            mediaDetailsText.Margin = new Thickness(0, 2, 0, 0);
            mediaDetailsText.FontSize = 11.5;
            mediaDetailsText.Foreground = SecondaryText;
            mediaDetailsText.TextTrimming = TextTrimming.CharacterEllipsis;
            mediaTextPanel.Children.Add(mediaDetailsText);
            Grid.SetColumn(mediaTextPanel, 1);
            infoGrid.Children.Add(mediaTextPanel);
            infoPanel.Child = infoGrid;
            form.Children.Add(infoPanel);

            Grid progressHeader = new Grid();
            progressHeader.Margin = new Thickness(1, 11, 1, 0);
            progressHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            progressHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            progressStateText = new TextBlock();
            progressStateText.Text = "等待下载 · 0%";
            progressStateText.FontSize = 11.5;
            progressStateText.Foreground = SecondaryText;
            Grid.SetColumn(progressStateText, 0);
            progressHeader.Children.Add(progressStateText);

            progressBytesText = new TextBlock();
            progressBytesText.Text = "0 B";
            progressBytesText.FontSize = 11.5;
            progressBytesText.Foreground = SecondaryText;
            progressBytesText.HorizontalAlignment = HorizontalAlignment.Right;
            Grid.SetColumn(progressBytesText, 1);
            progressHeader.Children.Add(progressBytesText);
            form.Children.Add(progressHeader);

            progressTrack = new Border();
            progressTrack.Height = 8;
            progressTrack.Margin = new Thickness(0, 6, 0, 0);
            progressTrack.Background = MakeBrush("#E7EBF2");
            progressTrack.CornerRadius = new CornerRadius(4);
            progressTrack.HorizontalAlignment = HorizontalAlignment.Stretch;
            progressTrack.SizeChanged += delegate { RefreshProgressWidth(); };
            progressFill = new Border();
            progressFill.Height = 8;
            progressFill.Width = 0;
            progressFill.HorizontalAlignment = HorizontalAlignment.Left;
            progressFill.Background = AccentBrush;
            progressFill.CornerRadius = new CornerRadius(4);
            progressTrack.Child = progressFill;
            form.Children.Add(progressTrack);

            downloadButton = CreateButton("开始下载 MP4", AccentBrush, Brushes.White, 12);
            downloadButton.Height = 46;
            downloadButton.Margin = new Thickness(0, 13, 0, 0);
            downloadButton.FontSize = 14;
            downloadButton.FontWeight = FontWeights.SemiBold;
            downloadButton.IsDefault = true;
            downloadButton.Click += OnDownloadButtonClicked;
            form.Children.Add(downloadButton);

            card.Child = form;
            Grid.SetRow(card, 1);
            root.Children.Add(card);

            TextBlock footer = new TextBlock();
            footer.Text = "仅保存你有权下载的内容，不支持加密或 DRM 视频";
            footer.Margin = new Thickness(0, 10, 0, 0);
            footer.HorizontalAlignment = HorizontalAlignment.Center;
            footer.FontSize = 11;
            footer.Foreground = MakeBrush("#8993A3");
            Grid.SetRow(footer, 2);
            root.Children.Add(footer);

            return root;
        }

        private static TextBlock CreateFieldLabel(string text)
        {
            TextBlock label = new TextBlock();
            label.Text = text;
            label.FontSize = 12.5;
            label.FontWeight = FontWeights.SemiBold;
            label.Foreground = PrimaryText;
            return label;
        }

        private static Border CreateInputBorder()
        {
            Border border = new Border();
            border.Height = 42;
            border.Padding = new Thickness(12, 0, 12, 0);
            border.Background = Brushes.White;
            border.BorderBrush = InputBorderBrush;
            border.BorderThickness = new Thickness(1);
            border.CornerRadius = new CornerRadius(10);
            return border;
        }

        private static TextBox CreateTextBox(bool readOnly)
        {
            TextBox textBox = new TextBox();
            textBox.IsReadOnly = readOnly;
            textBox.BorderThickness = new Thickness(0);
            textBox.Background = Brushes.Transparent;
            textBox.Foreground = readOnly ? SecondaryText : PrimaryText;
            textBox.FontSize = 13;
            textBox.VerticalContentAlignment = VerticalAlignment.Center;
            textBox.HorizontalScrollBarVisibility = ScrollBarVisibility.Hidden;
            textBox.VerticalScrollBarVisibility = ScrollBarVisibility.Disabled;
            textBox.Padding = new Thickness(0);
            return textBox;
        }

        private static Button CreateButton(string text, Brush background, Brush foreground, double radius)
        {
            Button button = new Button();
            button.Content = text;
            button.Height = 42;
            button.Background = background;
            button.Foreground = foreground;
            button.BorderThickness = new Thickness(0);
            button.Cursor = Cursors.Hand;
            button.FontSize = 12.5;
            button.FontWeight = FontWeights.SemiBold;
            button.Padding = new Thickness(12, 0, 12, 0);
            button.Template = CreateButtonTemplate(radius);

            Style style = new Style(typeof(Button));
            style.Setters.Add(new Setter(UIElement.OpacityProperty, 1.0));
            Trigger hover = new Trigger();
            hover.Property = UIElement.IsMouseOverProperty;
            hover.Value = true;
            hover.Setters.Add(new Setter(UIElement.OpacityProperty, 0.90));
            style.Triggers.Add(hover);
            Trigger pressed = new Trigger();
            pressed.Property = Button.IsPressedProperty;
            pressed.Value = true;
            pressed.Setters.Add(new Setter(UIElement.OpacityProperty, 0.78));
            style.Triggers.Add(pressed);
            Trigger disabled = new Trigger();
            disabled.Property = UIElement.IsEnabledProperty;
            disabled.Value = false;
            disabled.Setters.Add(new Setter(UIElement.OpacityProperty, 0.55));
            style.Triggers.Add(disabled);
            button.Style = style;
            return button;
        }

        private static ControlTemplate CreateButtonTemplate(double radius)
        {
            FrameworkElementFactory border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(radius));
            border.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background")
            {
                RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent)
            });

            FrameworkElementFactory presenter = new FrameworkElementFactory(typeof(ContentPresenter));
            presenter.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            presenter.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            presenter.SetBinding(ContentPresenter.ContentProperty, new System.Windows.Data.Binding("Content")
            {
                RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent)
            });
            presenter.SetBinding(ContentPresenter.MarginProperty, new System.Windows.Data.Binding("Padding")
            {
                RelativeSource = new System.Windows.Data.RelativeSource(System.Windows.Data.RelativeSourceMode.TemplatedParent)
            });
            border.AppendChild(presenter);

            ControlTemplate template = new ControlTemplate(typeof(Button));
            template.VisualTree = border;
            return template;
        }

        private void OnUrlTextChanged(object sender, TextChangedEventArgs e)
        {
            if (urlPlaceholder != null)
            {
                urlPlaceholder.Visibility = String.IsNullOrWhiteSpace(urlTextBox.Text)
                    ? Visibility.Visible
                    : Visibility.Collapsed;
            }

            if (!isDownloading && !String.IsNullOrEmpty(completedPath))
            {
                ResetCompletedState();
            }
        }

        private void OnPasteClicked(object sender, RoutedEventArgs e)
        {
            try
            {
                if (Clipboard.ContainsText())
                {
                    urlTextBox.Text = Clipboard.GetText().Trim();
                    urlTextBox.CaretIndex = urlTextBox.Text.Length;
                    urlTextBox.Focus();
                }
                else
                {
                    ShowMessage("剪贴板中没有可粘贴的文字。", "无法粘贴", MessageBoxImage.Information);
                }
            }
            catch (Exception ex)
            {
                ShowMessage("暂时无法读取剪贴板：" + ex.Message, "无法粘贴", MessageBoxImage.Warning);
            }
        }

        private void OnChooseDirectoryClicked(object sender, RoutedEventArgs e)
        {
            using (System.Windows.Forms.FolderBrowserDialog dialog = new System.Windows.Forms.FolderBrowserDialog())
            {
                dialog.Description = "选择视频保存位置";
                dialog.ShowNewFolderButton = true;
                if (Directory.Exists(outputTextBox.Text))
                {
                    dialog.SelectedPath = outputTextBox.Text;
                }

                if (dialog.ShowDialog() == System.Windows.Forms.DialogResult.OK)
                {
                    outputTextBox.Text = dialog.SelectedPath;
                    outputTextBox.ToolTip = dialog.SelectedPath;
                    if (!isDownloading && !String.IsNullOrEmpty(completedPath))
                    {
                        ResetCompletedState();
                    }
                }
            }
        }

        private void OnDownloadButtonClicked(object sender, RoutedEventArgs e)
        {
            if (isDownloading)
            {
                RequestCancelFromUser();
                return;
            }

            if (!String.IsNullOrEmpty(completedPath))
            {
                OpenCompletedFileLocation();
                return;
            }

            StartDownload();
        }

        private void StartDownload()
        {
            string url = urlTextBox.Text.Trim();
            Uri parsedUrl;
            string validationMessage;
            if (!ValidateUrl(url, out parsedUrl, out validationMessage))
            {
                ShowMessage(validationMessage, "网址不可用", MessageBoxImage.Warning);
                urlTextBox.Focus();
                urlTextBox.SelectAll();
                return;
            }

            string outputDirectory = outputTextBox.Text.Trim();
            if (!Directory.Exists(outputDirectory))
            {
                ShowMessage("保存目录不存在，请重新选择一个有效目录。", "保存位置不可用", MessageBoxImage.Warning);
                return;
            }

            string applicationDirectory = AppDomain.CurrentDomain.BaseDirectory;
            string nodePath = Path.Combine(applicationDirectory, "tools", "node.exe");
            string workerPath = Path.Combine(applicationDirectory, "downloader.js");
            if (!File.Exists(nodePath) || !File.Exists(workerPath))
            {
                ShowMessage("程序组件不完整。请确认 tools\\node.exe 和 downloader.js 与本程序一起保存。",
                    "缺少下载组件", MessageBoxImage.Error);
                return;
            }

            ResetForNewDownload();
            int run = ++currentRun;
            Process process = new Process();
            ProcessStartInfo startInfo = new ProcessStartInfo();
            startInfo.FileName = nodePath;
            startInfo.Arguments = QuoteArgument(workerPath) + " download";
            startInfo.WorkingDirectory = applicationDirectory;
            startInfo.UseShellExecute = false;
            startInfo.CreateNoWindow = true;
            startInfo.RedirectStandardOutput = true;
            startInfo.RedirectStandardError = true;
            startInfo.RedirectStandardInput = true;
            startInfo.StandardOutputEncoding = Encoding.UTF8;
            startInfo.StandardErrorEncoding = Encoding.UTF8;
            startInfo.EnvironmentVariables["VIDEOSAVER_URL"] = parsedUrl.AbsoluteUri;
            startInfo.EnvironmentVariables["VIDEOSAVER_OUTPUT"] = outputDirectory;
            process.StartInfo = startInfo;

            process.OutputDataReceived += delegate(object outputSender, DataReceivedEventArgs outputArgs)
            {
                if (!String.IsNullOrWhiteSpace(outputArgs.Data))
                {
                    ParseWorkerLine(outputArgs.Data, run);
                }
            };
            process.ErrorDataReceived += delegate(object errorSender, DataReceivedEventArgs errorArgs)
            {
                if (!String.IsNullOrWhiteSpace(errorArgs.Data))
                {
                    lastErrorLine = errorArgs.Data.Trim();
                }
            };

            try
            {
                if (!process.Start())
                {
                    throw new InvalidOperationException("下载进程未能启动。");
                }

                activeProcess = process;
                isDownloading = true;
                SetInputsEnabled(false);
                downloadButton.Content = "取消下载";
                downloadButton.Background = MakeBrush("#334155");
                downloadButton.IsEnabled = true;
                SetStatusVisual("正在解析网址…", "正在连接并识别视频源", AccentBrush, AccentSoftBrush, "…");
                progressStateText.Text = "正在准备 · 0%";
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();

                Task.Factory.StartNew(delegate
                {
                    int exitCode = -1;
                    try
                    {
                        process.WaitForExit();
                        exitCode = process.ExitCode;
                    }
                    catch
                    {
                        exitCode = -1;
                    }

                    Dispatcher.BeginInvoke(new Action(delegate
                    {
                        OnWorkerExited(process, run, exitCode);
                    }), DispatcherPriority.Background);
                }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            }
            catch (Exception ex)
            {
                try
                {
                    process.Dispose();
                }
                catch
                {
                }

                activeProcess = null;
                isDownloading = false;
                SetInputsEnabled(true);
                RestoreDownloadButton();
                SetStatusVisual("无法启动下载", ex.Message, ErrorBrush, MakeBrush("#FEF2F2"), "!");
                ShowMessage("无法启动下载组件：" + ex.Message, "启动失败", MessageBoxImage.Error);
            }
        }

        private void ParseWorkerLine(string line, int run)
        {
            Dictionary<string, object> workerEvent;
            try
            {
                JavaScriptSerializer serializer = new JavaScriptSerializer();
                object parsed = serializer.DeserializeObject(line);
                workerEvent = parsed as Dictionary<string, object>;
                if (workerEvent == null)
                {
                    return;
                }
            }
            catch
            {
                return;
            }

            Dispatcher.BeginInvoke(new Action(delegate
            {
                if (run == currentRun)
                {
                    HandleWorkerEvent(workerEvent);
                }
            }), DispatcherPriority.Background);
        }

        private void HandleWorkerEvent(Dictionary<string, object> workerEvent)
        {
            string eventType = GetText(workerEvent, "type");
            if (String.Equals(eventType, "status", StringComparison.OrdinalIgnoreCase))
            {
                string phase = GetText(workerEvent, "phase");
                string message = GetText(workerEvent, "message");
                string status = String.IsNullOrWhiteSpace(message) ? GetPhaseText(phase) : message;
                mediaDetailsText.Text = status;
                progressStateText.Text = status + " · " + progressPercent.ToString("0", CultureInfo.InvariantCulture) + "%";
                return;
            }

            if (String.Equals(eventType, "metadata", StringComparison.OrdinalIgnoreCase))
            {
                ApplyMetadata(workerEvent);
                return;
            }

            if (String.Equals(eventType, "progress", StringComparison.OrdinalIgnoreCase))
            {
                ApplyProgress(workerEvent);
                return;
            }

            if (String.Equals(eventType, "retry", StringComparison.OrdinalIgnoreCase))
            {
                long index = GetLong(workerEvent, "index");
                long attempt = GetLong(workerEvent, "attempt");
                long maximum = GetLong(workerEvent, "maxAttempts");
                string retryText = "网络波动，正在重试";
                if (index > 0)
                {
                    retryText += "第 " + index.ToString(CultureInfo.InvariantCulture) + " 个分片";
                }
                if (attempt > 0 && maximum > 0)
                {
                    retryText += "（" + attempt.ToString(CultureInfo.InvariantCulture) + "/" + maximum.ToString(CultureInfo.InvariantCulture) + "）";
                }
                mediaDetailsText.Text = retryText;
                progressStateText.Text = "下载重试 · " + progressPercent.ToString("0", CultureInfo.InvariantCulture) + "%";
                statusIconBorder.Background = MakeBrush("#FFF7ED");
                statusIconText.Foreground = WarningBrush;
                statusIconText.Text = "↻";
                return;
            }

            if (String.Equals(eventType, "complete", StringComparison.OrdinalIgnoreCase))
            {
                pendingCompletedPath = GetText(workerEvent, "path");
                string cleanupWarning = GetText(workerEvent, "cleanupWarning");
                if (!String.IsNullOrWhiteSpace(cleanupWarning))
                {
                    pendingWarningMessage = cleanupWarning;
                }
                long size = GetLong(workerEvent, "size");
                double duration = GetDouble(workerEvent, "duration");
                string title = GetText(workerEvent, "title");
                string part = GetText(workerEvent, "part");
                if (!String.IsNullOrWhiteSpace(title))
                {
                    mediaTitleText.Text = JoinTitleAndPart(title, part);
                }
                mediaDetailsText.Text = "MP4 文件已保存" + (duration > 0 ? " · " + FormatDuration(duration) : String.Empty);
                progressBytesText.Text = size > 0 ? FormatBytes(size) : progressBytesText.Text;
                SetProgress(100);
                progressStateText.Text = "保存完成 · 100%";
                statusIconBorder.Background = MakeBrush("#ECFDF3");
                statusIconText.Foreground = SuccessBrush;
                statusIconText.Text = "✓";
                downloadButton.Content = "正在完成…";
                downloadButton.IsEnabled = false;
                return;
            }

            if (String.Equals(eventType, "warning", StringComparison.OrdinalIgnoreCase))
            {
                pendingWarningMessage = GetText(workerEvent, "message");
                if (!String.IsNullOrWhiteSpace(pendingWarningMessage))
                {
                    mediaDetailsText.Text = pendingWarningMessage;
                    statusIconBorder.Background = MakeBrush("#FFF7ED");
                    statusIconText.Foreground = WarningBrush;
                    statusIconText.Text = "!";
                }
                return;
            }

            if (String.Equals(eventType, "error", StringComparison.OrdinalIgnoreCase))
            {
                pendingErrorMessage = GetText(workerEvent, "message");
                if (String.IsNullOrWhiteSpace(pendingErrorMessage))
                {
                    pendingErrorMessage = "下载过程中发生未知错误。";
                }
                SetStatusVisual("下载失败", pendingErrorMessage, ErrorBrush, MakeBrush("#FEF2F2"), "!");
                progressStateText.Text = "下载失败 · " + progressPercent.ToString("0", CultureInfo.InvariantCulture) + "%";
            }
        }

        private void ApplyMetadata(Dictionary<string, object> workerEvent)
        {
            string title = GetText(workerEvent, "title");
            string part = GetText(workerEvent, "part");
            long width = GetLong(workerEvent, "width");
            long height = GetLong(workerEvent, "height");
            long segments = GetLong(workerEvent, "segments");
            double duration = GetDouble(workerEvent, "duration");

            mediaTitleText.Text = String.IsNullOrWhiteSpace(title) ? "已识别视频" : JoinTitleAndPart(title, part);
            List<string> details = new List<string>();
            if (width > 0 && height > 0)
            {
                details.Add(width.ToString(CultureInfo.InvariantCulture) + "×" + height.ToString(CultureInfo.InvariantCulture));
            }
            if (duration > 0)
            {
                details.Add(FormatDuration(duration));
            }
            if (segments > 0)
            {
                details.Add(segments.ToString(CultureInfo.InvariantCulture) + " 个分片");
            }
            mediaDetailsText.Text = details.Count > 0 ? String.Join(" · ", details.ToArray()) : "视频信息已读取";
            statusIconBorder.Background = AccentSoftBrush;
            statusIconText.Foreground = AccentBrush;
            statusIconText.Text = "✓";
        }

        private void ApplyProgress(Dictionary<string, object> workerEvent)
        {
            long completed = GetLong(workerEvent, "completed");
            long total = GetLong(workerEvent, "total");
            long bytes = GetLong(workerEvent, "bytes");
            long speed = GetLong(workerEvent, "speedBps");
            double percent = GetDouble(workerEvent, "percent");
            if (percent <= 0 && total > 0)
            {
                percent = completed * 100.0 / total;
            }
            SetProgress(percent);

            string state = "正在下载";
            if (completed >= 0 && total > 0)
            {
                state += " " + completed.ToString(CultureInfo.InvariantCulture) + "/" + total.ToString(CultureInfo.InvariantCulture);
            }
            progressStateText.Text = state + " · " + progressPercent.ToString("0.0", CultureInfo.InvariantCulture) + "%";

            string byteText = FormatBytes(bytes);
            if (speed > 0)
            {
                byteText += " · " + FormatBytes(speed) + "/s";
            }
            progressBytesText.Text = byteText;
            statusIconBorder.Background = AccentSoftBrush;
            statusIconText.Foreground = AccentBrush;
            statusIconText.Text = "↓";
        }

        private void OnWorkerExited(Process process, int run, int exitCode)
        {
            if (run != currentRun)
            {
                SafeDispose(process);
                return;
            }

            if (Object.ReferenceEquals(activeProcess, process))
            {
                activeProcess = null;
            }
            isDownloading = false;
            SetInputsEnabled(true);

            if (exitCode == 0 && !String.IsNullOrWhiteSpace(pendingCompletedPath))
            {
                completedPath = pendingCompletedPath;
                pendingCompletedPath = null;
                pendingErrorMessage = null;
                downloadButton.Content = "打开文件所在位置";
                downloadButton.Background = AccentBrush;
                downloadButton.IsEnabled = true;
                progressStateText.Text = "保存完成 · 100%";
                SetProgress(100);
                if (!String.IsNullOrWhiteSpace(pendingWarningMessage))
                {
                    SetStatusVisual("视频已保存，但清理未完全完成", pendingWarningMessage,
                        WarningBrush, MakeBrush("#FFF7ED"), "!");
                }
            }
            else if (cancelRequested)
            {
                pendingCompletedPath = null;
                pendingErrorMessage = null;
                if (!String.IsNullOrWhiteSpace(pendingWarningMessage))
                {
                    SetStatusVisual("下载已取消，但清理未完全完成", pendingWarningMessage,
                        WarningBrush, MakeBrush("#FFF7ED"), "!");
                }
                else
                {
                    SetStatusVisual("下载已取消", "未完成的临时文件已清理", SecondaryText, MakeBrush("#F1F5F9"), "×");
                }
                progressStateText.Text = "已取消 · " + progressPercent.ToString("0", CultureInfo.InvariantCulture) + "%";
                RestoreDownloadButton();
            }
            else
            {
                string message = pendingErrorMessage;
                if (String.IsNullOrWhiteSpace(message))
                {
                    message = !String.IsNullOrWhiteSpace(lastErrorLine)
                        ? lastErrorLine
                        : "下载器提前退出，请稍后重试。";
                }
                SetStatusVisual("下载失败", message, ErrorBrush, MakeBrush("#FEF2F2"), "!");
                progressStateText.Text = "下载失败 · " + progressPercent.ToString("0", CultureInfo.InvariantCulture) + "%";
                RestoreDownloadButton();
                if (!shutdownStarted)
                {
                    ShowMessage(message, "下载失败", MessageBoxImage.Error);
                }
            }

            SafeDispose(process);
        }

        private void RequestCancelFromUser()
        {
            if (cancelRequested)
            {
                return;
            }

            Process process = activeProcess;
            if (!SendCancel(process))
            {
                return;
            }

            cancelRequested = true;
            downloadButton.Content = "正在取消…";
            downloadButton.IsEnabled = false;
            mediaDetailsText.Text = "正在停止任务并清理临时文件";
            progressStateText.Text = "正在取消 · " + progressPercent.ToString("0", CultureInfo.InvariantCulture) + "%";
            Task.Factory.StartNew(delegate
            {
                WaitForExitAndTerminateTree(process);
            }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        }

        private static bool SendCancel(Process process)
        {
            if (!IsProcessRunning(process))
            {
                return false;
            }

            try
            {
                process.StandardInput.WriteLine("cancel");
                process.StandardInput.Flush();
                return true;
            }
            catch
            {
                return false;
            }
        }

        private void OpenCompletedFileLocation()
        {
            if (String.IsNullOrWhiteSpace(completedPath) || !File.Exists(completedPath))
            {
                ShowMessage("找不到已保存的文件，它可能已被移动或删除。", "文件不存在", MessageBoxImage.Warning);
                ResetCompletedState();
                return;
            }

            try
            {
                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = "explorer.exe";
                startInfo.Arguments = "/select," + QuoteArgument(completedPath);
                startInfo.UseShellExecute = true;
                Process.Start(startInfo);
            }
            catch (Exception ex)
            {
                ShowMessage("无法打开文件所在位置：" + ex.Message, "打开失败", MessageBoxImage.Warning);
            }
        }

        private void OnWindowClosing(object sender, CancelEventArgs e)
        {
            if (closingAllowed || shutdownStarted)
            {
                if (shutdownStarted && !closingAllowed)
                {
                    e.Cancel = true;
                }
                return;
            }

            Process process = activeProcess;
            if (!isDownloading || !IsProcessRunning(process))
            {
                return;
            }

            MessageBoxResult result = MessageBox.Show(this,
                "视频仍在下载。关闭窗口将取消任务并清理临时文件，确定要退出吗？",
                "确认退出",
                MessageBoxButton.YesNo,
                MessageBoxImage.Warning,
                MessageBoxResult.No);
            if (result != MessageBoxResult.Yes)
            {
                e.Cancel = true;
                return;
            }

            e.Cancel = true;
            shutdownStarted = true;
            cancelRequested = true;
            IsEnabled = false;
            SendCancel(process);

            Task.Factory.StartNew(delegate
            {
                WaitForExitAndTerminateTree(process);
                Dispatcher.BeginInvoke(new Action(delegate
                {
                    closingAllowed = true;
                    Close();
                }), DispatcherPriority.Send);
            }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
        }

        private void OnWindowClosed(object sender, EventArgs e)
        {
            SafeDispose(activeProcess);
            activeProcess = null;
        }

        private static void WaitForExitAndTerminateTree(Process process)
        {
            if (process == null)
            {
                return;
            }

            bool exited = false;
            int processId = 0;
            try
            {
                processId = process.Id;
                // 大型任务可能需要数秒删除数千个临时分片；给下载核心足够时间安全清理。
                exited = process.WaitForExit(30000);
            }
            catch
            {
                exited = true;
            }

            if (!exited && processId > 0)
            {
                try
                {
                    ProcessStartInfo killInfo = new ProcessStartInfo();
                    killInfo.FileName = Path.Combine(Environment.SystemDirectory, "taskkill.exe");
                    killInfo.Arguments = "/PID " + processId.ToString(CultureInfo.InvariantCulture) + " /T /F";
                    killInfo.UseShellExecute = false;
                    killInfo.CreateNoWindow = true;
                    using (Process killer = Process.Start(killInfo))
                    {
                        if (killer != null)
                        {
                            killer.WaitForExit(5000);
                        }
                    }
                }
                catch
                {
                }
            }
        }

        private void ResetForNewDownload()
        {
            completedPath = null;
            pendingCompletedPath = null;
            pendingErrorMessage = null;
            pendingWarningMessage = null;
            lastErrorLine = null;
            cancelRequested = false;
            progressBytesText.Text = "0 B";
            SetProgress(0);
        }

        private void ResetCompletedState()
        {
            completedPath = null;
            pendingCompletedPath = null;
            RestoreDownloadButton();
            SetStatusVisual("等待开始", "粘贴 FreeOK 播放页或 HTTPS m3u8 地址", AccentBrush, AccentSoftBrush, "↓");
            progressStateText.Text = "等待下载 · 0%";
            progressBytesText.Text = "0 B";
            SetProgress(0);
        }

        private void RestoreDownloadButton()
        {
            downloadButton.Content = "开始下载 MP4";
            downloadButton.Background = AccentBrush;
            downloadButton.IsEnabled = true;
        }

        private void SetInputsEnabled(bool enabled)
        {
            urlTextBox.IsEnabled = enabled;
            outputTextBox.IsEnabled = enabled;
            pasteButton.IsEnabled = enabled;
            chooseButton.IsEnabled = enabled;
        }

        private void SetStatusVisual(string title, string details, Brush iconColor, Brush iconBackground, string icon)
        {
            mediaTitleText.Text = title;
            mediaDetailsText.Text = details;
            statusIconText.Text = icon;
            statusIconText.Foreground = iconColor;
            statusIconBorder.Background = iconBackground;
        }

        private void SetProgress(double percent)
        {
            if (Double.IsNaN(percent) || Double.IsInfinity(percent))
            {
                percent = 0;
            }
            progressPercent = Math.Max(0, Math.Min(100, percent));
            RefreshProgressWidth();
        }

        private void RefreshProgressWidth()
        {
            if (progressTrack == null || progressFill == null)
            {
                return;
            }
            progressFill.Width = Math.Max(0, progressTrack.ActualWidth * progressPercent / 100.0);
        }

        private static bool ValidateUrl(string value, out Uri parsedUrl, out string message)
        {
            parsedUrl = null;
            message = null;
            if (String.IsNullOrWhiteSpace(value))
            {
                message = "请先粘贴一个视频播放网址。";
                return false;
            }

            if (!Uri.TryCreate(value, UriKind.Absolute, out parsedUrl) ||
                !String.Equals(parsedUrl.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
            {
                message = "请输入完整的 HTTPS 网址。";
                return false;
            }

            bool directPlaylist = parsedUrl.AbsolutePath.EndsWith(".m3u8", StringComparison.OrdinalIgnoreCase);
            bool freeOkHost = String.Equals(parsedUrl.Host, "freeokk.pro", StringComparison.OrdinalIgnoreCase) ||
                String.Equals(parsedUrl.Host, "www.freeokk.pro", StringComparison.OrdinalIgnoreCase);
            bool freeOkPage = freeOkHost &&
                Regex.IsMatch(parsedUrl.AbsolutePath, @"^/play/\d+-\d+-\d+\.html$", RegexOptions.IgnoreCase);
            if (!directPlaylist && !freeOkPage)
            {
                message = "首版支持任意 FreeOK 播放页，以及直接的 HTTPS m3u8 地址。";
                return false;
            }

            return true;
        }

        private static string GetInitialOutputDirectory()
        {
            string path = Environment.GetFolderPath(Environment.SpecialFolder.MyVideos);
            if (String.IsNullOrWhiteSpace(path) || !Directory.Exists(path))
            {
                path = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            }
            if (String.IsNullOrWhiteSpace(path))
            {
                path = AppDomain.CurrentDomain.BaseDirectory;
            }
            return path;
        }

        private static string GetPhaseText(string phase)
        {
            if (String.Equals(phase, "resolve", StringComparison.OrdinalIgnoreCase))
            {
                return "正在解析播放页";
            }
            if (String.Equals(phase, "playlist", StringComparison.OrdinalIgnoreCase))
            {
                return "正在读取媒体清单";
            }
            if (String.Equals(phase, "download", StringComparison.OrdinalIgnoreCase))
            {
                return "正在下载视频分片";
            }
            if (String.Equals(phase, "remux", StringComparison.OrdinalIgnoreCase))
            {
                return "正在生成 MP4 文件";
            }
            if (String.Equals(phase, "verify", StringComparison.OrdinalIgnoreCase))
            {
                return "正在检查文件完整性";
            }
            if (String.Equals(phase, "cleanup", StringComparison.OrdinalIgnoreCase))
            {
                return "正在清理临时文件";
            }
            return "正在处理";
        }

        private static string JoinTitleAndPart(string title, string part)
        {
            if (String.IsNullOrWhiteSpace(part))
            {
                return title;
            }
            return title + " · " + part;
        }

        private static string FormatDuration(double seconds)
        {
            if (seconds <= 0 || Double.IsNaN(seconds) || Double.IsInfinity(seconds))
            {
                return "--:--";
            }
            TimeSpan duration = TimeSpan.FromSeconds(seconds);
            int hours = (int)Math.Floor(duration.TotalHours);
            if (hours > 0)
            {
                return hours.ToString("00", CultureInfo.InvariantCulture) + ":" +
                    duration.Minutes.ToString("00", CultureInfo.InvariantCulture) + ":" +
                    duration.Seconds.ToString("00", CultureInfo.InvariantCulture);
            }
            return duration.Minutes.ToString("00", CultureInfo.InvariantCulture) + ":" +
                duration.Seconds.ToString("00", CultureInfo.InvariantCulture);
        }

        private static string FormatBytes(long bytes)
        {
            if (bytes <= 0)
            {
                return "0 B";
            }
            string[] units = { "B", "KB", "MB", "GB", "TB" };
            double value = bytes;
            int unit = 0;
            while (value >= 1024 && unit < units.Length - 1)
            {
                value /= 1024;
                unit++;
            }
            string format = unit == 0 ? "0" : (value >= 100 ? "0" : "0.0");
            return value.ToString(format, CultureInfo.InvariantCulture) + " " + units[unit];
        }

        private static string GetText(Dictionary<string, object> data, string key)
        {
            object value;
            if (!data.TryGetValue(key, out value) || value == null)
            {
                return String.Empty;
            }
            return Convert.ToString(value, CultureInfo.InvariantCulture) ?? String.Empty;
        }

        private static long GetLong(Dictionary<string, object> data, string key)
        {
            object value;
            if (!data.TryGetValue(key, out value) || value == null)
            {
                return 0;
            }
            try
            {
                return Convert.ToInt64(value, CultureInfo.InvariantCulture);
            }
            catch
            {
                double number;
                return Double.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture),
                    NumberStyles.Float, CultureInfo.InvariantCulture, out number)
                    ? (long)number
                    : 0;
            }
        }

        private static double GetDouble(Dictionary<string, object> data, string key)
        {
            object value;
            if (!data.TryGetValue(key, out value) || value == null)
            {
                return 0;
            }
            try
            {
                return Convert.ToDouble(value, CultureInfo.InvariantCulture);
            }
            catch
            {
                double number;
                return Double.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture),
                    NumberStyles.Float, CultureInfo.InvariantCulture, out number)
                    ? number
                    : 0;
            }
        }

        private static bool IsProcessRunning(Process process)
        {
            if (process == null)
            {
                return false;
            }
            try
            {
                return !process.HasExited;
            }
            catch
            {
                return false;
            }
        }

        private static void SafeDispose(Process process)
        {
            if (process == null)
            {
                return;
            }
            try
            {
                process.Dispose();
            }
            catch
            {
            }
        }

        private static string QuoteArgument(string value)
        {
            return "\"" + value.Replace("\"", "\\\"") + "\"";
        }

        private void ShowMessage(string message, string caption, MessageBoxImage image)
        {
            MessageBox.Show(this, message, caption, MessageBoxButton.OK, image);
        }

        private static ImageSource LoadEmbeddedLogo()
        {
            Assembly assembly = typeof(MainWindow).Assembly;
            using (Stream stream = assembly.GetManifestResourceStream(EmbeddedLogoResourceName))
            {
                if (stream == null)
                {
                    throw new InvalidOperationException("程序缺少嵌入的 Logo 资源：" + EmbeddedLogoResourceName);
                }

                BitmapImage image = new BitmapImage();
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.StreamSource = stream;
                image.EndInit();
                image.Freeze();
                return image;
            }
        }

        private static Brush MakeBrush(string color)
        {
            Brush brush = (Brush)new BrushConverter().ConvertFromString(color);
            if (brush.CanFreeze)
            {
                brush.Freeze();
            }
            return brush;
        }
    }
}
