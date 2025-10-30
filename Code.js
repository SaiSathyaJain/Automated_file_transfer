// ==================== CONFIGURATION ====================
const CONFIG = {
  FOLDER_MAPPING: {
    'Destination': 'Source',
  },
  COPY_TIME_HOUR: 7,  // Copy at 7:00 AM
  COPY_TIME_MINUTE: 0,  // 7:00 AM (change to 30 for 7:30 AM)
  SCRIPT_PROPERTY_KEY: 'folderShareTracking',
  PARENT_FOLDER_ID: null
};

// ==================== MAIN FUNCTIONS ====================

function initialSetup() {
  try {
    const triggers = ScriptApp.getProjectTriggers();
    triggers.forEach(trigger => ScriptApp.deleteTrigger(trigger));
    
    // Create trigger to check for shares every 5 minutes
    ScriptApp.newTrigger('checkForNewShares')
      .timeBased()
      .everyMinutes(5)
      .create();
    
    const trackingData = scanAllFolders();
    saveTrackingData(trackingData);
    
    Logger.log('✅ Setup complete!');
    Logger.log('📊 Monitoring ' + Object.keys(CONFIG.FOLDER_MAPPING).length + ' folder(s)');
    Logger.log('⏰ Files will be copied at ' + CONFIG.COPY_TIME_HOUR + ':' + (CONFIG.COPY_TIME_MINUTE < 10 ? '0' : '') + CONFIG.COPY_TIME_MINUTE + ' AM');
    
  } catch (error) {
    Logger.log('❌ Error during setup: ' + error.message);
    throw error;
  }
}

function checkForNewShares() {
  try {
    Logger.log('🔍 Checking for new shares at ' + new Date().toLocaleString());
    
    const currentData = scanAllFolders();
    const previousData = loadTrackingData();
    const newShares = detectNewShares(previousData, currentData);
    
    if (newShares.length > 0) {
      Logger.log('🔔 Detected ' + newShares.length + ' new share(s)');
      
      newShares.forEach(shareInfo => {
        createScheduledCopyTrigger(shareInfo);
      });
    } else {
      Logger.log('ℹ️ No new shares detected');
    }
    
    saveTrackingData(currentData);
    
  } catch (error) {
    Logger.log('❌ Error checking shares: ' + error.message);
    sendErrorNotification(error);
  }
}

function getNextCopyTime() {
  const now = new Date();
  const copyTime = new Date();
  
  // Set to configured time today
  copyTime.setHours(CONFIG.COPY_TIME_HOUR);
  copyTime.setMinutes(CONFIG.COPY_TIME_MINUTE);
  copyTime.setSeconds(0);
  copyTime.setMilliseconds(0);
  
  // If that time has already passed today, schedule for tomorrow
  if (copyTime <= now) {
    copyTime.setDate(copyTime.getDate() + 1);
  }
  
  return copyTime;
}

function createScheduledCopyTrigger(shareInfo) {
  const copyAt = getNextCopyTime();
  const now = new Date();
  
  Logger.log('📅 Scheduling copy for "' + shareInfo.folderName + '"');
  Logger.log('   Shared at: ' + now.toLocaleString());
  Logger.log('   Will copy at: ' + copyAt.toLocaleString());
  Logger.log('   New users: ' + shareInfo.newUsers.join(', '));
  
  // Store share info in properties
  const triggerData = {
    folderId: shareInfo.folderId,
    folderName: shareInfo.folderName,
    sourceFolder: shareInfo.sourceFolder,
    newUsers: shareInfo.newUsers,
    sharedAt: now.toISOString()
  };
  
  const triggerId = 'copy_' + shareInfo.folderId + '_' + now.getTime();
  PropertiesService.getScriptProperties().setProperty(triggerId, JSON.stringify(triggerData));
  
  // Create one-time trigger for 7:00 AM
  const trigger = ScriptApp.newTrigger('executeCopy')
    .timeBased()
    .at(copyAt)
    .create();
  
  // Store trigger ID mapping
  PropertiesService.getScriptProperties().setProperty('trigger_' + trigger.getUniqueId(), triggerId);
  
  Logger.log('✅ Trigger created - ID: ' + triggerId);
  Logger.log('   Executes in ' + Math.round((copyAt - now) / (1000 * 60 * 60)) + ' hours');
}

function executeCopy(e) {
  try {
    Logger.log('⏰ Execute copy triggered at ' + new Date().toLocaleString());
    
    // Find and delete the trigger
    const triggers = ScriptApp.getProjectTriggers();
    let triggerId = null;
    
    if (e && e.triggerUid) {
      // Get trigger ID from mapping
      triggerId = PropertiesService.getScriptProperties().getProperty('trigger_' + e.triggerUid);
      
      // Delete the trigger
      for (let i = 0; i < triggers.length; i++) {
        if (triggers[i].getUniqueId() === e.triggerUid) {
          ScriptApp.deleteTrigger(triggers[i]);
          PropertiesService.getScriptProperties().deleteProperty('trigger_' + e.triggerUid);
          break;
        }
      }
    } else {
      // Manual execution - find first pending copy
      const props = PropertiesService.getScriptProperties();
      const allProps = props.getProperties();
      
      for (const key in allProps) {
        if (key.startsWith('copy_')) {
          triggerId = key;
          break;
        }
      }
    }
    
    if (!triggerId) {
      Logger.log('⚠️ No trigger data found');
      return;
    }
    
    // Get stored trigger data
    const props = PropertiesService.getScriptProperties();
    const triggerDataJson = props.getProperty(triggerId);
    
    if (!triggerDataJson) {
      Logger.log('⚠️ Trigger data not found for: ' + triggerId);
      return;
    }
    
    const shareInfo = JSON.parse(triggerDataJson);
    
    Logger.log('📁 Processing scheduled copy for: ' + shareInfo.folderName);
    Logger.log('   Originally shared at: ' + new Date(shareInfo.sharedAt).toLocaleString());
    
    const sourceFolder = findFolderByName(shareInfo.sourceFolder);
    
    if (!sourceFolder) {
      Logger.log('⚠️ Source folder not found: ' + shareInfo.sourceFolder);
      sendWarningEmail(shareInfo.folderName, shareInfo.sourceFolder);
      props.deleteProperty(triggerId);
      return;
    }
    
    const destFolder = DriveApp.getFolderById(shareInfo.folderId);
    const copiedCount = copyFilesToFolder(sourceFolder, destFolder);
    
    Logger.log('✅ Copied ' + copiedCount + ' file(s) from "' + shareInfo.sourceFolder + '" to "' + shareInfo.folderName + '"');
    
    sendSuccessEmail(shareInfo, copiedCount, shareInfo.sourceFolder);
    
    // Clean up trigger data
    props.deleteProperty(triggerId);
    
  } catch (error) {
    Logger.log('❌ Error in executeCopy: ' + error.message);
    sendErrorNotification(error);
  }
}

function scanAllFolders() {
  const trackingData = {};
  
  try {
    for (const destFolderName in CONFIG.FOLDER_MAPPING) {
      const folder = findFolderByName(destFolderName);
      
      if (!folder) {
        Logger.log('⚠️ Destination folder not found: ' + destFolderName);
        continue;
      }
      
      const folderId = folder.getId();
      const users = getFolderUsers(folder);
      
      trackingData[folderId] = {
        id: folderId,
        name: destFolderName,
        sourceFolder: CONFIG.FOLDER_MAPPING[destFolderName],
        users: users,
        lastChecked: new Date().toISOString()
      };
    }
    
  } catch (error) {
    Logger.log('⚠️ Error scanning folders: ' + error.message);
  }
  
  return trackingData;
}

function getFolderUsers(folder) {
  const users = [];
  
  try {
    const editors = folder.getEditors();
    editors.forEach(editor => users.push(editor.getEmail()));
    
    const viewers = folder.getViewers();
    viewers.forEach(viewer => users.push(viewer.getEmail()));
    
    const ownerEmail = folder.getOwner().getEmail();
    const uniqueUsers = [...new Set(users)].filter(email => email !== ownerEmail);
    
    return uniqueUsers;
  } catch (error) {
    Logger.log('⚠️ Error getting users for folder: ' + error.message);
    return [];
  }
}

function detectNewShares(previousData, currentData) {
  const newShares = [];
  
  for (const folderId in currentData) {
    const currentFolder = currentData[folderId];
    const previousFolder = previousData[folderId];
    
    if (!previousFolder) {
      if (currentFolder.users.length > 0) {
        newShares.push({
          folderId: folderId,
          folderName: currentFolder.name,
          sourceFolder: currentFolder.sourceFolder,
          newUsers: currentFolder.users,
          allUsers: currentFolder.users
        });
      }
    } else {
      const newUsers = currentFolder.users.filter(user => !previousFolder.users.includes(user));
      
      if (newUsers.length > 0) {
        newShares.push({
          folderId: folderId,
          folderName: currentFolder.name,
          sourceFolder: currentFolder.sourceFolder,
          newUsers: newUsers,
          allUsers: currentFolder.users
        });
      }
    }
  }
  
  return newShares;
}

function findFolderByName(folderName) {
  try {
    let folders;
    
    if (CONFIG.PARENT_FOLDER_ID) {
      const parentFolder = DriveApp.getFolderById(CONFIG.PARENT_FOLDER_ID);
      folders = parentFolder.getFoldersByName(folderName);
    } else {
      folders = DriveApp.getFoldersByName(folderName);
    }
    
    if (folders.hasNext()) {
      return folders.next();
    }
    
    return null;
  } catch (error) {
    Logger.log('⚠️ Error finding folder: ' + error.message);
    return null;
  }
}

function copyFilesToFolder(sourceFolder, destFolder) {
  let copiedCount = 0;
  
  try {
    const existingFiles = {};
    const destFiles = destFolder.getFiles();
    while (destFiles.hasNext()) {
      const file = destFiles.next();
      existingFiles[file.getName()] = true;
    }
    
    const sourceFiles = sourceFolder.getFiles();
    while (sourceFiles.hasNext()) {
      const file = sourceFiles.next();
      const fileName = file.getName();
      
      if (!existingFiles[fileName]) {
        file.makeCopy(fileName, destFolder);
        copiedCount++;
        Logger.log('📄 Copied: ' + fileName);
      } else {
        Logger.log('⏭️ Skipped (already exists): ' + fileName);
      }
    }
    
  } catch (error) {
    Logger.log('❌ Error copying files: ' + error.message);
  }
  
  return copiedCount;
}

function saveTrackingData(data) {
  try {
    PropertiesService.getScriptProperties().setProperty(CONFIG.SCRIPT_PROPERTY_KEY, JSON.stringify(data));
  } catch (error) {
    Logger.log('⚠️ Error saving tracking data: ' + error.message);
  }
}

function loadTrackingData() {
  try {
    const dataJson = PropertiesService.getScriptProperties().getProperty(CONFIG.SCRIPT_PROPERTY_KEY);
    return dataJson ? JSON.parse(dataJson) : {};
  } catch (error) {
    Logger.log('⚠️ Error loading tracking data: ' + error.message);
    return {};
  }
}

function sendSuccessEmail(shareInfo, fileCount, sourceFolderName) {
  try {
    const userEmail = Session.getActiveUser().getEmail();
    const subject = '✅ Files Auto-Copied at 7:00 AM: ' + shareInfo.folderName;
    const body = `Hello,\n\n` +
                 `Your destination folder "${shareInfo.folderName}" was shared on ${new Date(shareInfo.sharedAt).toLocaleString()} with:\n` +
                 `${shareInfo.newUsers.map(u => '  • ' + u).join('\n')}\n\n` +
                 `At 7:00 AM today, ${fileCount} file(s) were automatically copied FROM "${sourceFolderName}" TO "${shareInfo.folderName}".\n\n` +
                 `Shared Folder Link: https://drive.google.com/drive/folders/${shareInfo.folderId}\n\n` +
                 `Copy completed at: ${new Date().toLocaleString()}\n\n` +
                 `---\n` +
                 `Automated notification from Google Apps Script.`;
    
    MailApp.sendEmail({
      to: userEmail,
      subject: subject,
      body: body
    });
    
  } catch (error) {
    Logger.log('⚠️ Could not send success email: ' + error.message);
  }
}

function sendWarningEmail(destFolderName, sourceFolderName) {
  try {
    const userEmail = Session.getActiveUser().getEmail();
    const subject = '⚠️ Source Folder Not Found: ' + destFolderName;
    const body = `Hello,\n\n` +
                 `Your destination folder "${destFolderName}" was scheduled for copy, but the source folder was not found.\n\n` +
                 `Expected source folder: "${sourceFolderName}"\n\n` +
                 `Please ensure:\n` +
                 `1. The source folder exists\n` +
                 `2. The folder name matches exactly\n` +
                 `3. You have access to the source folder\n\n` +
                 `Timestamp: ${new Date().toLocaleString()}`;
    
    MailApp.sendEmail({
      to: userEmail,
      subject: subject,
      body: body
    });
    
  } catch (error) {
    Logger.log('⚠️ Could not send warning email: ' + error.message);
  }
}

function sendErrorNotification(error, folderName = 'Unknown') {
  try {
    const userEmail = Session.getActiveUser().getEmail();
    MailApp.sendEmail({
      to: userEmail,
      subject: '❌ Error in Folder Share Monitor',
      body: `Error in folder: ${folderName}\n\n${error.message}\n\n${error.stack}\n\n${new Date().toLocaleString()}`
    });
  } catch (e) {
    Logger.log('⚠️ Could not send error email: ' + e.message);
  }
}

function manualCopyForFolder(destFolderName) {
  try {
    if (!destFolderName) {
      Logger.log('❌ Please provide a destination folder name');
      return;
    }
    
    const sourceFolderName = CONFIG.FOLDER_MAPPING[destFolderName];
    
    if (!sourceFolderName) {
      Logger.log('❌ Folder not in mapping: ' + destFolderName);
      return;
    }
    
    const destFolder = findFolderByName(destFolderName);
    const sourceFolder = findFolderByName(sourceFolderName);
    
    if (!destFolder) {
      Logger.log('❌ Destination folder not found: ' + destFolderName);
      return;
    }
    
    if (!sourceFolder) {
      Logger.log('❌ Source folder not found: ' + sourceFolderName);
      return;
    }
    
    const copiedCount = copyFilesToFolder(sourceFolder, destFolder);
    
    Logger.log('✅ Manual copy completed. ' + copiedCount + ' file(s) copied from "' + sourceFolderName + '" to "' + destFolderName + '".');
    
  } catch (error) {
    Logger.log('❌ Error in manual copy: ' + error.message);
  }
}

function listMonitoredFolders() {
  const trackingData = loadTrackingData();
  
  Logger.log('📊 Currently monitoring ' + Object.keys(trackingData).length + ' folder(s):');
  Logger.log('---');
  
  for (const folderId in trackingData) {
    const folder = trackingData[folderId];
    Logger.log('📁 Destination: ' + folder.name);
    Logger.log('   Source: ' + folder.sourceFolder);
    Logger.log('   Users: ' + (folder.users.length > 0 ? folder.users.join(', ') : 'None'));
    Logger.log('---');
  }
}

function listPendingCopies() {
  const props = PropertiesService.getScriptProperties();
  const allProps = props.getProperties();
  
  Logger.log('📋 Pending Scheduled Copies:');
  Logger.log('---');
  
  let count = 0;
  for (const key in allProps) {
    if (key.startsWith('copy_')) {
      count++;
      const data = JSON.parse(allProps[key]);
      const copyTime = getNextCopyTime();
      
      Logger.log('📁 Copy #' + count + ': ' + data.folderName);
      Logger.log('   Shared at: ' + new Date(data.sharedAt).toLocaleString());
      Logger.log('   Will copy at: ' + copyTime.toLocaleString());
      Logger.log('   Users: ' + data.newUsers.join(', '));
      Logger.log('---');
    }
  }
  
  if (count === 0) {
    Logger.log('No pending copies');
  }
  
  Logger.log('Total: ' + count + ' pending copy/copies');
}

function removeAllTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(trigger => ScriptApp.deleteTrigger(trigger));
  Logger.log('✅ All triggers removed');
}

function clearTrackingData() {
  PropertiesService.getScriptProperties().deleteAllProperties();
  Logger.log('✅ All data cleared');
}

function testFileCopy(destFolderName) {
  try {
    if (!destFolderName) {
      Logger.log('❌ Please provide a destination folder name');
      return;
    }
    
    Logger.log('==================================');
    Logger.log('🧪 TESTING FILE COPY');
    Logger.log('==================================');
    Logger.log('Destination: ' + destFolderName);
    
    const sourceFolderName = CONFIG.FOLDER_MAPPING[destFolderName];
    
    if (!sourceFolderName) {
      Logger.log('❌ FAIL: Not in mapping');
      return { success: false };
    }
    
    Logger.log('Source: ' + sourceFolderName);
    
    const destFolder = findFolderByName(destFolderName);
    const sourceFolder = findFolderByName(sourceFolderName);
    
    if (!destFolder || !sourceFolder) {
      Logger.log('❌ FAIL: Folders not found');
      return { success: false };
    }
    
    Logger.log('✅ Both folders exist');
    
    const sourceFiles = [];
    const destFiles = {};
    
    let iter = sourceFolder.getFiles();
    while (iter.hasNext()) {
      sourceFiles.push(iter.next().getName());
    }
    
    iter = destFolder.getFiles();
    while (iter.hasNext()) {
      destFiles[iter.next().getName()] = true;
    }
    
    const missing = sourceFiles.filter(f => !destFiles[f]);
    
    Logger.log('Source files: ' + sourceFiles.length);
    Logger.log('Dest files: ' + Object.keys(destFiles).length);
    Logger.log('Missing: ' + missing.length);
    
    if (missing.length === 0 && sourceFiles.length > 0) {
      Logger.log('✅ ALL TESTS PASSED');
      return { success: true };
    } else {
      Logger.log('❌ TESTS FAILED');
      return { success: false };
    }
    
  } catch (error) {
    Logger.log('❌ Error: ' + error.message);
    return { success: false };
  }
}

function runMyTest() {
  testFileCopy("Destination");
}

function runManualCopyForFolder() {
  manualCopyForFolder("Destination");
}